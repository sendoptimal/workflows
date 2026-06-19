/**
 * Manual trigger: `POST /api/flows/:flowId/test-run`.
 *
 * Resolves the currently-deployed `test` version of the flow and enqueues a
 * run with the request body as the trigger input. Requires editor+ on the
 * flow's project.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTenantTx } from '@ncb/db';
import { FlowGraphSchema } from '@ncb/engine';
import { requirePermission } from '../lib/require-permission.js';
import { resolveLiveDeployment } from '../services/triggers.js';

export const flowRunRoutes: FastifyPluginAsync = (app) => {
  app.post(
    '/api/flows/:flowId/test-run',
    {
      schema: {
        params: z.object({ flowId: z.string().uuid() }),
        body: z.object({ triggerInput: z.unknown().optional() }).optional(),
      },
    },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId } = req.params as { flowId: string };
      const body = (req.body ?? {}) as { triggerInput?: unknown };

      const flow = await withTenantTx((tx) =>
        tx.flow.findUnique({
          where: { id: flowId },
          select: { id: true, orgId: true, projectId: true },
        }),
      );
      if (!flow) return reply.notFound('Flow not found');

      await requirePermission({
        userId: session.user.id,
        projectId: flow.projectId,
        minRole: 'editor',
      });

      const dep = await withTenantTx((tx) => resolveLiveDeployment(tx, flowId, 'test'));
      if (!dep) return reply.code(412).send({ error: 'No active test deployment' });

      const parsed = FlowGraphSchema.safeParse(dep.graph);
      if (!parsed.success) {
        return reply
          .code(500)
          .send({ error: 'Invalid stored graph', detail: parsed.error.message });
      }

      const enq = await app.engine.enqueueRun({
        orgId: flow.orgId,
        projectId: flow.projectId,
        flowId,
        flowVersionId: dep.flowVersionId,
        env: 'test',
        graph: parsed.data,
        triggerInput: body.triggerInput,
      });
      // A no-op producer (REDIS_URL unset) mints a runId but drops the job. For
      // a user-facing manual run that must surface as an error, not a 202 that
      // promises a run which will never execute.
      if (!enq.enqueued) {
        return reply
          .code(503)
          .send({ error: 'Run queue unavailable', detail: 'Engine producer is not configured' });
      }
      return reply.code(202).send({ runId: enq.runId, enqueued: enq.enqueued });
    },
  );
  return Promise.resolve();
};
