/**
 * Public webhook ingress: `POST /hooks/:publicId`.
 *
 * No auth (the unguessable `publicId` is the credential), but registered in
 * an encapsulated scope so it gets a custom content-type parser that yields
 * both the parsed JSON and the raw bytes needed for HMAC verification.
 *
 * Successful ingest enqueues a `run.execute` job and returns 202 Accepted.
 * Duplicate `Idempotency-Key` deliveries return 200 with `{duplicate: true}`.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTenantTx, enterTenant, getPrismaClient } from '@ncb/db';
import { FlowGraphSchema } from '@ncb/engine';
import {
  captureTriggerSample,
  claimDedupeKey,
  getWebhookTriggerByPublicId,
  resolveLiveDeployment,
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
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer' },
      (_req, body, parserDone) => {
        const buf = body as Buffer;
        parserDone(null, { raw: buf, json: null } satisfies HookBody);
      },
    );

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
        // lookup is the only way to discover the orgId we then enter.
        const trigger = await getPrismaClient().trigger.findUnique({
          where: { publicId },
          select: { orgId: true },
        });
        if (!trigger) return reply.notFound('Unknown webhook');
        enterTenant({ orgId: trigger.orgId });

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
          const startNode = parsed.data.nodes.find((n: { id: string }) => n.id === parsed.data.startNodeId) as
            | { inputs?: Record<string, unknown>; packKey?: string; packVersion?: string; unitKey?: string }
            | undefined;
          const nodeInputs = (startNode?.inputs ?? {}) as Record<string, unknown>;
          if (startNode && t.packKey && t.packVersion && t.unitKey) {
            const def = app.units.getTrigger(t.packKey, t.packVersion, t.unitKey);
            if (def?.type === 'webhook' && def.filter) {
              const pass = await def.filter({ payload: body.json, nodeInputs });
              if (!pass) return { kind: 'filtered' as const };
            }
          }

          await captureTriggerSample(tx, t.id, t.orgId, body.json);
          if (dedupeStr) {
            const fresh = await claimDedupeKey(tx, t.id, t.orgId, dedupeStr);
            if (!fresh) return { kind: 'duplicate' as const };
          }
          return {
            kind: 'ok' as const,
            trigger: t,
            flowVersionId: dep.flowVersionId,
            graph: parsed.data,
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
          idempotencyKey: dedupeStr,
        });
        return reply.code(202).send({
          runId: enq.runId,
          enqueued: enq.enqueued,
        });
      },
    );
    done();
  });
};
