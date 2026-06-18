/**
 * Whole-flow inline test runner.
 *
 *   POST /api/flows/:flowId/test-run-inline
 *     body: { graph: FlowGraph, triggerInput?: unknown }
 *
 * Executes an entire flow graph in-process via the engine's `runFlow` walker —
 * no queue, no database writes, no deployment required. The graph is taken
 * from the request body so the builder can run *in-progress edits* before
 * saving a FlowVersion. Events are accumulated in an in-memory store and folded
 * into the same `{ run, steps }` projection shape that a live run persists, so
 * the builder can paint per-step input → output → duration → error onto the
 * rail and surface a run-results panel.
 *
 * Connection-backed steps decrypt credentials inline (same as per-step test)
 * so OAuth steps (Google Sheets, Calendly, etc.) execute correctly.
 *
 * Requires editor+ on the flow's project.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { getPrismaClient, enterTenant, withTenantTx } from '@ncb/db';
import {
  FlowGraphSchema,
  InMemoryEventStore,
  runFlow,
  fold,
  type ExecutableUnit,
  type FlowNode,
  type UnitResolver,
  type ConnectionLoader,
} from '@ncb/engine';
import { requirePermission } from '../lib/require-permission.js';
import { loadConnectionCredential } from '../services/connections.js';

const ParamsSchema = z.object({ flowId: z.string().uuid() });
const BodySchema = z.object({
  graph: FlowGraphSchema,
  triggerInput: z.unknown().optional(),
});

const INLINE_RUN_TIMEOUT_MS = 30_000;

export const flowTestRunInlineRoutes: FastifyPluginAsync = (app) => {
  app.post(
    '/api/flows/:flowId/test-run-inline',
    { schema: { params: ParamsSchema, body: BodySchema } },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId } = req.params as z.infer<typeof ParamsSchema>;
      const body = req.body as z.infer<typeof BodySchema>;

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

      // Bridge the API's unit registry (`ResolvedUnit`) -> engine `ExecutableUnit`.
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

      // Build a connectionLoader that decrypts credentials inline (same as per-step test).
      const connectionLoader: ConnectionLoader = async (connectionId: string) => {
        return withTenantTx((tx) => loadConnectionCredential(tx, app.oauth.kek, connectionId));
      };

      const events = new InMemoryEventStore();
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), INLINE_RUN_TIMEOUT_MS);

      const runId = randomUUID();
      try {
        await runFlow({
          runId,
          orgId: flow.orgId,
          graph: body.graph,
          triggerInput: body.triggerInput ?? {},
          mode: 'test',
          events,
          resolver,
          connectionLoader,
          abortSignal: ac.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      const eventList = events.snapshot();
      const projection = fold(eventList);

      return reply.send({
        runId,
        run: projection.run,
        steps: projection.steps,
        events: eventList,
      });
    },
  );

  return Promise.resolve();
};
