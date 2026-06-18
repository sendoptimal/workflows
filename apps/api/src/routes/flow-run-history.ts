/**
 * Run history for a flow.
 *
 *   GET /api/flows/:flowId/runs
 *     query: { limit?: number, cursor?: string }
 *
 * Returns the most recent runs for a flow (both test and live), along with
 * their step-level results. Paginated via a cursor (the last run's createdAt).
 *
 * Requires viewer+ on the flow's project.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTenantTx, getPrismaClient, enterTenant } from '@ncb/db';
import { requirePermission } from '../lib/require-permission.js';

const ParamsSchema = z.object({ flowId: z.string().uuid() });
const QuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().optional(),
});

export const flowRunHistoryRoutes: FastifyPluginAsync = (app) => {
  app.get(
    '/api/flows/:flowId/runs',
    { schema: { params: ParamsSchema, querystring: QuerySchema } },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId } = req.params as z.infer<typeof ParamsSchema>;
      const { limit, cursor } = req.query as z.infer<typeof QuerySchema>;

      const prisma = getPrismaClient();
      const flow = await prisma.flow.findUnique({
        where: { id: flowId },
        select: { id: true, orgId: true, projectId: true },
      });
      if (!flow) return reply.notFound('Flow not found');

      await requirePermission({
        userId: session.user.id,
        projectId: flow.projectId,
        minRole: 'viewer',
      });
      enterTenant({ orgId: flow.orgId, userId: session.user.id });

      const runs = await withTenantTx((tx) =>
        tx.run.findMany({
          where: {
            flowId,
            ...(cursor ? { createdAt: { lt: new Date(cursor) } } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: limit,
          select: {
            id: true,
            env: true,
            status: true,
            startedAt: true,
            finishedAt: true,
            durationMs: true,
            createdAt: true,
            triggerId: true,
            steps: {
              orderBy: { startedAt: 'asc' },
              select: {
                id: true,
                nodeId: true,
                packKey: true,
                unitKey: true,
                status: true,
                attempt: true,
                durationMs: true,
                errorCode: true,
                errorMessage: true,
                input: true,
                output: true,
              },
            },
          },
        }),
      );

      // Also fetch recent RunLog entries for failed runs
      const failedRunIds = runs.filter((r) => r.status === 'failed').map((r) => r.id);
      let logs: {
        runId: string;
        nodeId: string | null;
        level: string;
        message: string;
        emittedAt: Date;
      }[] = [];
      if (failedRunIds.length > 0) {
        logs = await withTenantTx((tx) =>
          tx.runLog.findMany({
            where: { runId: { in: failedRunIds } },
            orderBy: { emittedAt: 'desc' },
            take: 100,
            select: {
              runId: true,
              nodeId: true,
              level: true,
              message: true,
              emittedAt: true,
            },
          }),
        );
      }

      const logsByRun = new Map<string, typeof logs>();
      for (const log of logs) {
        const arr = logsByRun.get(log.runId) ?? [];
        arr.push(log);
        logsByRun.set(log.runId, arr);
      }

      const nextCursor =
        runs.length === limit ? runs[runs.length - 1]!.createdAt.toISOString() : null;

      return reply.send({
        runs: runs.map((r) => ({
          id: r.id,
          env: r.env,
          status: r.status,
          startedAt: r.startedAt?.toISOString() ?? null,
          finishedAt: r.finishedAt?.toISOString() ?? null,
          durationMs: r.durationMs,
          createdAt: r.createdAt.toISOString(),
          steps: r.steps,
          logs: logsByRun.get(r.id) ?? [],
        })),
        nextCursor,
      });
    },
  );

  return Promise.resolve();
};
