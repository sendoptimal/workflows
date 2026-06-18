/**
 * Public webhook ingress: `POST /hooks/:publicId`.
 *
 * No auth (the unguessable `publicId` is the credential), but registered in
 * an encapsulated scope so it gets a custom content-type parser that yields
 * both the parsed JSON and the raw bytes needed for HMAC verification.
 *
 * Successful ingest enqueues a `run.execute` job and returns 202 Accepted.
 * Duplicate deliveries return 200 with `{duplicate: true}` — the dedupe key is
 * the `Idempotency-Key` header when present, else a pack-derived body key
 * (e.g. Stripe's `event.id` via the trigger's `dedupeKey`).
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTenantTx, enterTenant, getPrismaClient } from '@ncb/db';
import { FlowGraphSchema, type FlowGraph } from '@ncb/engine';
import {
  captureTriggerSample,
  claimDedupeKey,
  isDedupeKeyClaimed,
  getWebhookTriggerByPublicId,
  getConnectionWebhookByPublicId,
  getActiveTriggersForConnection,
  resolveLiveDeployment,
  type FanoutTrigger,
} from '../services/triggers.js';
import { verifyInboundWebhook } from '../services/webhook-lifecycle.js';

interface HookBody {
  raw: Buffer;
  json: unknown;
}

export const hooksRoutes: FastifyPluginAsync = async (app) => {
  await app.register((scope, _opts, done) => {
    // Replace the default JSON parser with one that preserves raw bytes.
    scope.removeContentTypeParser(['application/json']);
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_req, body, parserDone) => {
        const buf = body as Buffer;
        if (buf.length === 0) {
          parserDone(null, { raw: buf, json: null } satisfies HookBody);
          return;
        }
        try {
          const json: unknown = JSON.parse(buf.toString('utf8'));
          parserDone(null, { raw: buf, json } satisfies HookBody);
        } catch (err) {
          parserDone(err as Error, undefined);
        }
      },
    );
    // Allow text/* and application/* as raw too — many providers misreport.
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, parserDone) => {
      const buf = body as Buffer;
      parserDone(null, { raw: buf, json: null } satisfies HookBody);
    });

    scope.post(
      '/hooks/:publicId',
      {
        schema: { params: z.object({ publicId: z.string().min(16).max(128) }) },
      },
      async (req, reply) => {
        const { publicId } = req.params as { publicId: string };
        const body = (req.body ?? { raw: Buffer.alloc(0), json: null }) as HookBody;

        // Normalise inbound headers (first value wins) so the pack's verify()
        // can read provider-specific signature headers.
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          headers[k] = Array.isArray(v) ? v[0] : v;
        }
        const idempotencyKey = req.headers['idempotency-key'];
        const dedupeStr = Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey;

        // Tenant bootstrap: the publicId IS the credential, so a tenant-less
        // lookup is the only way to discover the orgId we then enter. A publicId
        // belongs to EITHER a shared connection endpoint (fan-out) or a single
        // isolated trigger.
        const prisma = getPrismaClient();
        const cwOrg = await prisma.connectionWebhook.findUnique({
          where: { publicId },
          select: { orgId: true },
        });
        let bootOrgId = cwOrg?.orgId ?? null;
        if (!bootOrgId) {
          const trig = await prisma.trigger.findUnique({
            where: { publicId },
            select: { orgId: true },
          });
          bootOrgId = trig?.orgId ?? null;
        }
        if (!bootOrgId) return reply.notFound('Unknown webhook');
        enterTenant({ orgId: bootOrgId });

        // ── Shared connection endpoint → fan out to every matching trigger ──
        if (cwOrg) {
          const fan = await withTenantTx(async (tx) => {
            const cw = await getConnectionWebhookByPublicId(tx, publicId);
            if (!cw) return { kind: 'not-found' as const };
            const triggers = await getActiveTriggersForConnection(tx, cw.connectionId, cw.env);
            if (triggers.length === 0) return { kind: 'no-subscribers' as const };

            // verify() is pack-level, so any active trigger's def verifies the
            // shared endpoint's signature once for the whole fan-out.
            const rep = triggers[0]!;
            const verified = await verifyInboundWebhook(
              app,
              {
                packKey: cw.packKey,
                packVersion: cw.packVersion,
                unitKey: rep.unitKey,
                hmacSecret: cw.hmacSecret,
              },
              body.raw,
              headers,
            );
            if (!verified) return { kind: 'bad-signature' as const };

            const matches: {
              trigger: FanoutTrigger;
              flowVersionId: string;
              graph: FlowGraph;
              dedupeKey?: string;
            }[] = [];
            for (const t of triggers) {
              const def =
                t.packKey && t.packVersion && t.unitKey
                  ? app.units.getTrigger(t.packKey, t.packVersion, t.unitKey)
                  : null;
              // Route by event type: a trigger whose filter() rejects this
              // payload is simply not for this event.
              if (def?.type === 'webhook' && def.filter) {
                const pass = await def.filter({ payload: body.json, nodeInputs: t.config });
                if (!pass) continue;
              }
              const dep = await resolveLiveDeployment(tx, t.flowId, cw.env);
              if (!dep) continue;
              const parsed = FlowGraphSchema.safeParse(dep.graph);
              if (!parsed.success) {
                app.log.warn(
                  { flowId: t.flowId },
                  '[hooks] shared ingress: invalid stored graph, skipping',
                );
                continue;
              }
              await captureTriggerSample(tx, t.id, t.orgId, body.json);
              // Dedupe per trigger (each flow runs at most once per event).
              let dedupeKey = dedupeStr;
              if (!dedupeKey && def?.type === 'webhook' && def.dedupeKey) {
                try {
                  dedupeKey = def.dedupeKey(body.json) ?? undefined;
                } catch {
                  dedupeKey = undefined;
                }
              }
              if (dedupeKey) {
                // Read-only short-circuit; the row is CLAIMED only after the
                // run is durably enqueued (below), so a crash in between can't
                // mark the event seen without it having run.
                if (await isDedupeKeyClaimed(tx, t.id, dedupeKey)) continue;
              }
              matches.push({
                trigger: t,
                flowVersionId: dep.flowVersionId,
                graph: parsed.data,
                dedupeKey,
              });
            }
            return { kind: 'ok' as const, env: cw.env, matches };
          });

          if (fan.kind === 'not-found') return reply.notFound('Unknown webhook');
          if (fan.kind === 'no-subscribers') return reply.code(200).send({ ignored: true });
          if (fan.kind === 'bad-signature') return reply.unauthorized('Bad signature');

          const runs: { runId: string; flowId: string }[] = [];
          for (const m of fan.matches) {
            const enq = await app.engine.enqueueRun({
              orgId: m.trigger.orgId,
              projectId: m.trigger.projectId,
              flowId: m.trigger.flowId,
              flowVersionId: m.flowVersionId,
              env: fan.env,
              graph: m.graph,
              triggerInput: body.json,
              triggerId: m.trigger.id,
              idempotencyKey: m.dedupeKey,
            });
            // Record the dedupe key ONLY after the run is durably queued. The
            // enqueue is idempotent (jobId = dedupeKey), so a re-delivery after
            // a crash here re-queues the same job rather than losing the event.
            const dk = m.dedupeKey;
            if (dk) {
              await withTenantTx((tx) => claimDedupeKey(tx, m.trigger.id, m.trigger.orgId, dk));
            }
            runs.push({ runId: enq.runId, flowId: m.trigger.flowId });
          }
          return reply.code(202).send({ fanout: runs.length, runs });
        }

        // ── Isolated single-trigger endpoint (unchanged) ──
        const result = await withTenantTx(async (tx) => {
          const t = await getWebhookTriggerByPublicId(tx, publicId);
          if (!t) return { kind: 'not-found' as const };
          if (t.status !== 'active') return { kind: 'paused' as const };
          if (!(await verifyInboundWebhook(app, t, body.raw, headers))) {
            return { kind: 'bad-signature' as const };
          }
          const dep = await resolveLiveDeployment(tx, t.flowId, t.env);
          if (!dep) return { kind: 'no-deployment' as const };
          const parsed = FlowGraphSchema.safeParse(dep.graph);
          if (!parsed.success) {
            return { kind: 'bad-graph' as const, error: parsed.error.message };
          }

          // Run the pack's filter() if declared — lets packs drop events that
          // don't match the trigger's configured inputs (e.g. a specific event type).
          const startNode = parsed.data.nodes.find(
            (n: { id: string }) => n.id === parsed.data.startNodeId,
          ) as
            | {
                inputs?: Record<string, unknown>;
                packKey?: string;
                packVersion?: string;
                unitKey?: string;
              }
            | undefined;
          const nodeInputs = (startNode?.inputs ?? {}) as Record<string, unknown>;
          const def =
            t.packKey && t.packVersion && t.unitKey
              ? app.units.getTrigger(t.packKey, t.packVersion, t.unitKey)
              : null;
          if (startNode && def?.type === 'webhook' && def.filter) {
            const pass = await def.filter({ payload: body.json, nodeInputs });
            if (!pass) return { kind: 'filtered' as const };
          }

          await captureTriggerSample(tx, t.id, t.orgId, body.json);

          // Dedupe key precedence: the `Idempotency-Key` header (sender-supplied)
          // wins; otherwise let the pack derive one from the body (e.g. Stripe's
          // `event.id`) so at-least-once redeliveries collapse to a single run.
          let dedupeKey = dedupeStr;
          if (!dedupeKey && def?.type === 'webhook' && def.dedupeKey) {
            try {
              dedupeKey = def.dedupeKey(body.json) ?? undefined;
            } catch {
              dedupeKey = undefined;
            }
          }
          if (dedupeKey) {
            // Read-only short-circuit; claimed after enqueue (below).
            if (await isDedupeKeyClaimed(tx, t.id, dedupeKey)) {
              return { kind: 'duplicate' as const };
            }
          }
          return {
            kind: 'ok' as const,
            trigger: t,
            flowVersionId: dep.flowVersionId,
            graph: parsed.data,
            dedupeKey,
          };
        });

        if (result.kind === 'not-found') return reply.notFound('Unknown webhook');
        if (result.kind === 'paused') return reply.code(409).send({ error: 'Trigger paused' });
        if (result.kind === 'bad-signature') return reply.unauthorized('Bad signature');
        if (result.kind === 'filtered') return reply.code(200).send({ filtered: true });
        if (result.kind === 'duplicate') return reply.code(200).send({ duplicate: true });
        if (result.kind === 'no-deployment') {
          return reply.code(412).send({ error: 'No active deployment for env' });
        }
        if (result.kind === 'bad-graph') {
          return reply.code(500).send({ error: 'Invalid stored flow graph', detail: result.error });
        }

        const enq = await app.engine.enqueueRun({
          orgId: result.trigger.orgId,
          projectId: result.trigger.projectId,
          flowId: result.trigger.flowId,
          flowVersionId: result.flowVersionId,
          env: result.trigger.env,
          graph: result.graph,
          triggerInput: body.json,
          triggerId: result.trigger.id,
          idempotencyKey: result.dedupeKey,
        });
        // Claim the dedupe key only after the run is durably enqueued, so a
        // crash between accept and enqueue re-delivers instead of losing it.
        const dk = result.dedupeKey;
        if (dk) {
          await withTenantTx((tx) =>
            claimDedupeKey(tx, result.trigger.id, result.trigger.orgId, dk),
          );
        }
        return reply.code(202).send({
          runId: enq.runId,
          enqueued: enq.enqueued,
        });
      },
    );
    done();
  });
};
