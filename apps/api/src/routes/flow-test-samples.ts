/**
 * Per-user, per-node test-output cache.
 *
 *   GET    /api/flows/:flowId/test-samples
 *     -> { samples: Record<nodeId, output> }
 *
 *   PUT    /api/flows/:flowId/test-samples/:nodeId      body: { output: unknown }
 *     -> { ok: true }
 *
 *   DELETE /api/flows/:flowId/test-samples/:nodeId
 *     -> { ok: true }
 *
 * These are the values the data picker uses when wiring `{{ steps.X.output.Y }}`
 * references in the next step. Scoped to the current user so two collaborators
 * can drive independent test passes. RLS isolates by org.
 */
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { enterTenant, getPrismaClient, withTenantTx } from '@ncb/db';
import { requirePermission } from '../lib/require-permission.js';

const FlowIdParam = z.object({ flowId: z.string().uuid() });
const NodeKeyParams = z.object({
  flowId: z.string().uuid(),
  nodeId: z.string().min(1),
});
const PutBody = z.object({ output: z.unknown() });

async function loadFlow(flowId: string): Promise<{ orgId: string; projectId: string } | null> {
  const prisma = getPrismaClient();
  return prisma.flow.findUnique({
    where: { id: flowId },
    select: { orgId: true, projectId: true },
  });
}

export const flowTestSamplesRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get(
    '/api/flows/:flowId/test-samples',
    { schema: { params: FlowIdParam } },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId } = req.params as z.infer<typeof FlowIdParam>;

      const flow = await loadFlow(flowId);
      if (!flow) return reply.notFound('Flow not found');
      await requirePermission({
        userId: session.user.id,
        projectId: flow.projectId,
        minRole: 'viewer',
      });
      enterTenant({ orgId: flow.orgId, userId: session.user.id });

      const rows = await withTenantTx((tx) =>
        tx.flowTestSample.findMany({
          where: { flowId, userId: session.user.id },
          select: { nodeId: true, output: true, capturedAt: true, updatedAt: true },
        }),
      );
      const samples: Record<string, { output: unknown; capturedAt: string; updatedAt: string }> =
        {};
      for (const r of rows) {
        samples[r.nodeId] = {
          output: r.output,
          capturedAt: r.capturedAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        };
      }
      return { samples };
    },
  );

  app.put(
    '/api/flows/:flowId/test-samples/:nodeId',
    { schema: { params: NodeKeyParams, body: PutBody } },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId, nodeId } = req.params as z.infer<typeof NodeKeyParams>;
      const { output } = req.body as z.infer<typeof PutBody>;

      const flow = await loadFlow(flowId);
      if (!flow) return reply.notFound('Flow not found');
      await requirePermission({
        userId: session.user.id,
        projectId: flow.projectId,
        minRole: 'editor',
      });
      enterTenant({ orgId: flow.orgId, userId: session.user.id });

      await withTenantTx((tx) =>
        tx.flowTestSample.upsert({
          where: {
            flowId_userId_nodeId: { flowId, userId: session.user.id, nodeId },
          },
          create: {
            flowId,
            userId: session.user.id,
            nodeId,
            orgId: flow.orgId,
            output: output as never,
          },
          update: { output: output as never },
        }),
      );
      return { ok: true };
    },
  );

  app.delete(
    '/api/flows/:flowId/test-samples/:nodeId',
    { schema: { params: NodeKeyParams } },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId, nodeId } = req.params as z.infer<typeof NodeKeyParams>;

      const flow = await loadFlow(flowId);
      if (!flow) return reply.notFound('Flow not found');
      await requirePermission({
        userId: session.user.id,
        projectId: flow.projectId,
        minRole: 'editor',
      });
      enterTenant({ orgId: flow.orgId, userId: session.user.id });

      await withTenantTx((tx) =>
        tx.flowTestSample.deleteMany({
          where: { flowId, userId: session.user.id, nodeId },
        }),
      );
      return { ok: true };
    },
  );

  done();
};
