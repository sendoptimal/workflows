/**
 * Per-step test runner.
 *
 *   POST /api/flows/:flowId/nodes/:nodeId/test-run
 *     body: { node: FlowNode, upstreamOutputs?: Record<nodeId, output> }
 *
 * Executes a single node in-process — no queue, no database writes, no
 * delivery side-effects beyond what the unit itself triggers. Used by the
 * Zapier-style flow builder to drive its "Test step" action. The node body
 * is taken from the request so the user can test in-progress edits *before*
 * saving a new FlowVersion.
 *
 * Returns the raw unit output (validated against the unit's output schema)
 * plus the events the engine emitted while executing — `step.started`,
 * `step.completed` / `step.failed`. The event payloads are exactly what land
 * in `run_events` for a live run, so the UI can render the same shapes.
 *
 * Requires editor+ on the flow's project.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { getPrismaClient, enterTenant, withTenantTx } from '@ncb/db';
import {
  FlowNodeSchema,
  InMemoryEventStore,
  buildRunContext,
  executeStep,
  resolveExpressions,
  type ExecutableUnit,
  type FlowNode,
  type UnitResolver,
} from '@ncb/engine';
import { randomUUID } from 'node:crypto';
import { requirePermission } from '../lib/require-permission.js';
import { UnitRegistryError } from '../registry/registry.js';
import { loadConnectionCredential } from '../services/connections.js';

const ParamsSchema = z.object({
  flowId: z.string().uuid(),
  nodeId: z.string().min(1),
});

const BodySchema = z.object({
  node: FlowNodeSchema,
  upstreamOutputs: z.record(z.string(), z.unknown()).optional(),
});

const TEST_RUN_TIMEOUT_MS = 30_000;

export const flowNodeTestRoutes: FastifyPluginAsync = (app) => {
  app.post(
    '/api/flows/:flowId/nodes/:nodeId/test-run',
    { schema: { params: ParamsSchema, body: BodySchema } },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId, nodeId } = req.params as z.infer<typeof ParamsSchema>;
      const body = req.body as z.infer<typeof BodySchema>;

      if (body.node.id !== nodeId) {
        return reply.badRequest('node.id does not match URL :nodeId');
      }

      const prisma = getPrismaClient();
      const flow = await prisma.flow.findUnique({
        where: { id: flowId },
        select: { id: true, orgId: true, projectId: true },
      });
      if (!flow) return reply.notFound('Flow not found');

      await requirePermission({
        userId: session.user.id,
        projectId: flow.projectId,
        minRole: 'editor',
      });
      enterTenant({ orgId: flow.orgId, userId: session.user.id });

      // Triggers aren't executable units — "testing" a trigger yields a sample
      // payload (Zapier-style) so the next steps can map `{{ steps.X.output }}`.
      // Prefer the most recent real captured sample; fall back to a synthetic
      // one derived from the trigger's sample schema.
      const trigger = app.units.getTrigger(
        body.node.packKey,
        body.node.packVersion,
        body.node.unitKey,
      );
      if (trigger) {
        let output: unknown = null;
        // 1. Catch-hook style: prefer the most recent REAL payload captured from
        // an actual inbound delivery to this flow's webhook (e.g. a test event
        // sent from Strapi/Zapier). This is what makes "Test" show live data for
        // webhook triggers that have no provider pull.
        if (trigger.type === 'webhook') {
          try {
            const captured = await withTenantTx(async (tx) => {
              const row = await tx.trigger.findFirst({
                where: { flowId, type: 'webhook' },
                orderBy: { updatedAt: 'desc' },
                select: { id: true },
              });
              if (!row) return null;
              const sample = await tx.triggerSample.findFirst({
                where: { triggerId: row.id },
                orderBy: { capturedAt: 'desc' },
                select: { payload: true },
              });
              return sample?.payload ?? null;
            });
            if (captured !== null) output = captured;
          } catch {
            // Fall through to provider pull / synthetic sample.
          }
        }
        // 2. Zapier-style: pull a recent REAL record from the provider when the
        // trigger + a connection support it; fall back to a synthetic sample.
        if (output === null && body.node.connectionId) {
          try {
            const connection = await withTenantTx((tx) =>
              loadConnectionCredential(tx, app.oauth.kek, body.node.connectionId!),
            );
            if (connection) {
              const fetch = buildRunContext({
                runId: 'trigger-sample',
                stepId: 'trigger-sample',
                nodeId: 'trigger-sample',
                attempt: 1,
                mode: 'test',
                inputs: {},
                abortSignal: new AbortController().signal,
              }).fetch;
              const nodeInputs = (body.node.inputs ?? {}) as Record<string, unknown>;
              // Prefer fetchSamples (real recent records) for any trigger that
              // defines it — webhook OR polling. Polling triggers that bootstrap
              // their cursor return nothing from poll() on the first call, so
              // fetchSamples is the only way they surface real data here.
              if ('fetchSamples' in trigger && trigger.fetchSamples) {
                const samples = await trigger.fetchSamples({ connection, fetch, nodeInputs });
                if (Array.isArray(samples) && samples.length > 0) output = samples[0];
              }
              if (output === null && trigger.type === 'polling') {
                const res = await trigger.poll({ connection, cursor: null, fetch, nodeInputs });
                if (res.items.length > 0) output = res.items[0];
              }
            }
          } catch {
            // Fall through to the synthetic sample.
          }
        }
        output ??= sampleFromJsonSchema(z.toJSONSchema(trigger.sampleSchema));
        return reply.send({
          outcome: 'succeeded',
          output,
          unit: {
            packKey: body.node.packKey,
            packVersion: body.node.packVersion,
            unitKey: trigger.key,
            unitVersion: 1,
          },
          events: [],
          resolvedInput: {},
        });
      }

      // Build an ad-hoc resolver around the API's unit registry. Bridges
      // `ResolvedUnit` (registry) -> `ExecutableUnit` (engine).
      const resolver: UnitResolver = {
        resolve(node: FlowNode): ExecutableUnit {
          const r = app.units.getUnit(
            node.packKey,
            node.packVersion,
            node.unitKey,
            node.unitVersion,
          );
          return {
            packKey: r.packKey,
            packVersion: r.packVersion,
            unitKey: r.unitKey,
            unitVersion: r.unitVersion,
            inputs: r.inputs,
            outputs: r.outputs,
            run: r.run,
            ...(r.retry ? { retry: r.retry } : {}),
          };
        },
      };

      const resolvedInput = resolveExpressions(body.node.inputs, body.upstreamOutputs ?? {});

      // Load the connection payload up front (decrypts inside the
      // tenant-scoped transaction so RLS gates the read).
      let connection: unknown;
      if (body.node.connectionId) {
        try {
          connection = await withTenantTx((tx) =>
            loadConnectionCredential(tx, app.oauth.kek, body.node.connectionId!),
          );
        } catch {
          return reply.code(424).send({
            outcome: 'failed',
            errorCode: 'engine.connection_decrypt_failed',
            errorMessage: 'Could not decrypt the linked connection.',
          });
        }
        if (connection === null) {
          return reply.code(424).send({
            outcome: 'failed',
            errorCode: 'engine.connection_not_found',
            errorMessage: 'The linked connection no longer exists.',
          });
        }
      }

      const events = new InMemoryEventStore();
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), TEST_RUN_TIMEOUT_MS);

      let outcome;
      try {
        outcome = await executeStep({
          runId: randomUUID(),
          orgId: flow.orgId,
          node: body.node,
          resolvedInput,
          attempt: 1,
          mode: 'test',
          events,
          resolver,
          abortSignal: ac.signal,
          connection,
        });
      } catch (err) {
        if (err instanceof UnitRegistryError) {
          return reply.notFound(err.message);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }

      const eventList = events.snapshot();

      if (outcome.kind === 'succeeded') {
        return reply.send({
          outcome: 'succeeded',
          output: outcome.output,
          unit: {
            packKey: outcome.unit.packKey,
            packVersion: outcome.unit.packVersion,
            unitKey: outcome.unit.unitKey,
            unitVersion: outcome.unit.unitVersion,
          },
          events: eventList,
          resolvedInput,
        });
      }

      return reply.send({
        outcome: 'failed',
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
        unit: outcome.unit
          ? {
              packKey: outcome.unit.packKey,
              packVersion: outcome.unit.packVersion,
              unitKey: outcome.unit.unitKey,
              unitVersion: outcome.unit.unitVersion,
            }
          : null,
        events: eventList,
        resolvedInput,
      });
    },
  );

  return Promise.resolve();
};

/** Build a representative sample value from a JSON Schema (for trigger tests). */
function sampleFromJsonSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return null;
  const s = schema as Record<string, unknown>;
  if (s.default !== undefined) return s.default;
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum) && s.enum.length > 0) return (s.enum as unknown[])[0];
  if (Array.isArray(s.anyOf) && s.anyOf.length > 0)
    return sampleFromJsonSchema((s.anyOf as unknown[])[0]);
  if (Array.isArray(s.oneOf) && s.oneOf.length > 0)
    return sampleFromJsonSchema((s.oneOf as unknown[])[0]);

  const type: unknown = Array.isArray(s.type) ? (s.type as unknown[])[0] : s.type;
  switch (type) {
    case 'object': {
      const props = (s.properties ?? {}) as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) out[k] = sampleFromJsonSchema(v);
      return out;
    }
    case 'array':
      return [sampleFromJsonSchema(s.items)];
    case 'string': {
      const fmt = s.format;
      if (fmt === 'email') return 'sample@example.com';
      if (fmt === 'uri' || fmt === 'url') return 'https://example.com';
      if (fmt === 'date-time') return new Date(0).toISOString();
      if (fmt === 'uuid') return '00000000-0000-0000-0000-000000000000';
      return 'sample';
    }
    case 'integer':
    case 'number':
      return 0;
    case 'boolean':
      return true;
    case 'null':
      return null;
    default:
      return null;
  }
}
