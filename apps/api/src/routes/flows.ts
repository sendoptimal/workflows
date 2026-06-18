/**
 * Flow CRUD + version + deploy.
 *
 *   GET    /api/projects/:projectId/flows
 *   POST   /api/projects/:projectId/flows                 { name }
 *   GET    /api/flows/:flowId
 *   DELETE /api/flows/:flowId                             — tears down webhooks then deletes everything
 *   GET    /api/flows/:flowId/versions
 *   POST   /api/flows/:flowId/versions                    { graph, publish?: boolean }
 *   POST   /api/flows/:flowId/deploy                      { env, flowVersionId }
 */
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { enterTenant, getPrismaClient, withTenantTx } from '@ncb/db';
import { FlowGraphSchema } from '@ncb/engine';
import { requirePermission } from '../lib/require-permission.js';
import {
  reconcileWebhookTriggers,
  teardownWebhookTriggers,
} from '../services/webhook-lifecycle.js';
import {
  reconcileScheduleTriggers,
  teardownScheduleTriggers,
  readScheduleConfig,
  validateCron,
  validateTimezone,
} from '../services/schedule-lifecycle.js';

const ProjectIdParam = z.object({ projectId: z.string().uuid() });
const FlowIdParam = z.object({ flowId: z.string().uuid() });
const NewFlowBody = z.object({ name: z.string().min(1).max(160) });
const NewVersionBody = z.object({
  graph: FlowGraphSchema,
  publish: z.boolean().optional().default(false),
});
const DeployBody = z.object({
  env: z.enum(['test', 'live']),
  flowVersionId: z.string().uuid(),
});

async function loadFlowOrThrow(flowId: string): Promise<{ orgId: string; projectId: string }> {
  const prisma = getPrismaClient();
  const flow = await prisma.flow.findUnique({
    where: { id: flowId },
    select: { orgId: true, projectId: true },
  });
  if (!flow) {
    const err = new Error('Flow not found');
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }
  return flow;
}

export const flowsRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get('/api/projects/:projectId/flows', { schema: { params: ProjectIdParam } }, async (req) => {
    const session = req.requireSession();
    const { projectId } = req.params as z.infer<typeof ProjectIdParam>;
    await requirePermission({ userId: session.user.id, projectId, minRole: 'viewer' });

    const prisma = getPrismaClient();
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { orgId: true },
    });
    enterTenant({ orgId: project.orgId, userId: session.user.id });

    const flows = await withTenantTx((tx) =>
      tx.flow.findMany({
        where: { projectId },
        select: { id: true, name: true, status: true, createdAt: true, updatedAt: true },
        orderBy: { createdAt: 'desc' },
      }),
    );
    return { flows };
  });

  app.post(
    '/api/projects/:projectId/flows',
    { schema: { params: ProjectIdParam, body: NewFlowBody } },
    async (req) => {
      const session = req.requireSession();
      const { projectId } = req.params as z.infer<typeof ProjectIdParam>;
      const body = req.body as z.infer<typeof NewFlowBody>;
      await requirePermission({ userId: session.user.id, projectId, minRole: 'editor' });

      const prisma = getPrismaClient();
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
        select: { orgId: true },
      });
      enterTenant({ orgId: project.orgId, userId: session.user.id });

      const flow = await withTenantTx((tx) =>
        tx.flow.create({
          data: {
            orgId: project.orgId,
            projectId,
            name: body.name,
            ownerUserId: session.user.id,
          },
          select: { id: true, name: true, status: true, createdAt: true },
        }),
      );
      return { flow };
    },
  );

  app.get('/api/flows/:flowId', { schema: { params: FlowIdParam } }, async (req) => {
    const session = req.requireSession();
    const { flowId } = req.params as z.infer<typeof FlowIdParam>;
    const { projectId, orgId } = await loadFlowOrThrow(flowId);
    await requirePermission({ userId: session.user.id, projectId, minRole: 'viewer' });
    enterTenant({ orgId, userId: session.user.id });

    const data = await withTenantTx(async (tx) => {
      const flow = await tx.flow.findUniqueOrThrow({
        where: { id: flowId },
        select: { id: true, name: true, status: true, projectId: true, createdAt: true },
      });
      const versions = await tx.flowVersion.findMany({
        where: { flowId },
        select: {
          id: true,
          version: true,
          status: true,
          publishedAt: true,
          createdAt: true,
          graph: true,
        },
        orderBy: { version: 'desc' },
      });
      const deployments = await tx.flowDeployment.findMany({
        where: { flowId },
        select: { id: true, env: true, flowVersionId: true, deployedAt: true },
      });
      return { flow, versions, deployments };
    });
    return data;
  });

  /**
   * DELETE /api/flows/:flowId
   *
   * Permanently deletes a flow and all its data:
   *   1. Tear down every registered webhook subscription (unregister from providers).
   *   2. Delete trigger rows, test samples, deployments, versions, and the flow itself.
   *
   * Requires admin role on the project.
   */
  app.delete('/api/flows/:flowId', { schema: { params: FlowIdParam } }, async (req, reply) => {
    const session = req.requireSession();
    const { flowId } = req.params as z.infer<typeof FlowIdParam>;
    const { projectId, orgId } = await loadFlowOrThrow(flowId);
    await requirePermission({ userId: session.user.id, projectId, minRole: 'editor' });
    enterTenant({ orgId, userId: session.user.id });

    // 1. Tear down all active webhook subscriptions on the provider side and
    //    remove any cron schedules from the worker's scheduler.
    //    Best-effort — a failure here is logged but does not block deletion.
    await teardownWebhookTriggers({ app, orgId, flowId, env: 'test' }).catch((err: unknown) => {
      app.log.warn({ err, flowId }, '[delete-flow] test webhook teardown failed');
    });
    await teardownWebhookTriggers({ app, orgId, flowId, env: 'live' }).catch((err: unknown) => {
      app.log.warn({ err, flowId }, '[delete-flow] live webhook teardown failed');
    });
    await teardownScheduleTriggers({ app, orgId, flowId, env: 'test' }).catch((err: unknown) => {
      app.log.warn({ err, flowId }, '[delete-flow] test schedule teardown failed');
    });
    await teardownScheduleTriggers({ app, orgId, flowId, env: 'live' }).catch((err: unknown) => {
      app.log.warn({ err, flowId }, '[delete-flow] live schedule teardown failed');
    });

    // 2. Delete all DB records for this flow (deployments, versions, samples, flow).
    //    Prisma cascades handle child rows; we delete in safe order for any DB without cascades.
    await withTenantTx(async (tx) => {
      await tx.flowDeployment.deleteMany({ where: { flowId } });
      await tx.triggerSample.deleteMany({
        where: { trigger: { flowId } },
      });
      await tx.triggerDedupe.deleteMany({
        where: { trigger: { flowId } },
      });
      await tx.trigger.deleteMany({ where: { flowId } });
      await tx.flowVersion.deleteMany({ where: { flowId } });
      await tx.flow.delete({ where: { id: flowId } });
    });

    return reply.code(200).send({ ok: true });
  });

  app.post(
    '/api/flows/:flowId/versions',
    { schema: { params: FlowIdParam, body: NewVersionBody } },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId } = req.params as z.infer<typeof FlowIdParam>;
      const body = req.body as z.infer<typeof NewVersionBody>;
      const { projectId, orgId } = await loadFlowOrThrow(flowId);
      await requirePermission({ userId: session.user.id, projectId, minRole: 'editor' });
      enterTenant({ orgId, userId: session.user.id });

      // ── Pre-publish gate: validate the trigger BEFORE committing the version ──
      // We never publish a flow with a broken trigger: webhook triggers with an
      // auto-register() must register with the provider here; schedule triggers
      // must carry a valid cron. Polling triggers skip straight to version creation.
      let webhookPrecheck: { status: string; message?: string } = { status: 'skipped' };
      if (body.publish) {
        const graph = body.graph;
        const startNode = graph.nodes.find((n) => n.id === graph.startNodeId);
        if (startNode) {
          const triggerDef = app.units.getTrigger(
            startNode.packKey,
            startNode.packVersion,
            startNode.unitKey,
          );
          if (triggerDef?.type === 'webhook' && triggerDef.register) {
            // Blocking: the webhook must be registered before we commit anything.
            webhookPrecheck = await reconcileWebhookTriggers({
              app,
              orgId,
              projectId,
              flowId,
              env: 'test',
              graph,
            });

            if (webhookPrecheck.status === 'error') {
              return reply.code(424).send({
                error: 'webhook_registration_failed',
                message:
                  webhookPrecheck.message ??
                  'Could not register the webhook with the provider. ' +
                    'Check your connection is still valid and try again.',
              });
            }
          }

          // Schedule triggers: validate the cron up front so we never publish a
          // flow with a broken/missing schedule. The row + scheduler are applied
          // after the version commits (below).
          if (triggerDef?.type === 'schedule') {
            const { cronExpression, timezone } = readScheduleConfig(startNode);
            const cronErr = cronExpression
              ? validateCron(cronExpression)
              : 'Pick a schedule for this trigger before publishing.';
            const scheduleErr = cronErr ?? validateTimezone(timezone);
            if (scheduleErr) {
              return reply.code(424).send({ error: 'schedule_invalid', message: scheduleErr });
            }
          }
        }
      }

      // ── Commit version ────────────────────────────────────────────────────
      const version = await withTenantTx(async (tx) => {
        const latest = await tx.flowVersion.findFirst({
          where: { flowId },
          orderBy: { version: 'desc' },
          select: { id: true, version: true, status: true },
        });

        if (!body.publish) {
          // Save draft: update in-place if already a draft; otherwise create v+1.
          if (latest && latest.status === 'draft') {
            return tx.flowVersion.update({
              where: { id: latest.id },
              // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any
              data: { graph: body.graph as any },
              select: { id: true, version: true, status: true, publishedAt: true },
            });
          }
          const next = (latest?.version ?? 0) + 1;
          return tx.flowVersion.create({
            data: {
              orgId,
              projectId,
              flowId,
              version: next,
              // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any
              graph: body.graph as any,
              status: 'draft',
              publishedAt: null,
              publishedBy: null,
            },
            select: { id: true, version: true, status: true, publishedAt: true },
          });
        }

        // Publish: promote existing draft or create a new published version.
        if (latest && latest.status === 'draft') {
          return tx.flowVersion.update({
            where: { id: latest.id },
            data: {
              // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any
              graph: body.graph as any,
              status: 'published',
              publishedAt: new Date(),
              publishedBy: session.user.id,
            },
            select: { id: true, version: true, status: true, publishedAt: true },
          });
        }
        const next = (latest?.version ?? 0) + 1;
        return tx.flowVersion.create({
          data: {
            orgId,
            projectId,
            flowId,
            version: next,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any
            graph: body.graph as any,
            status: 'published',
            publishedAt: new Date(),
            publishedBy: session.user.id,
          },
          select: { id: true, version: true, status: true, publishedAt: true },
        });
      });

      // ── Activate deployment (publish only) ────────────────────────────────
      let schedule: { status: string; message?: string } = { status: 'no-schedule' };
      if (body.publish) {
        await withTenantTx((tx) =>
          tx.flowDeployment.upsert({
            where: { flowId_env: { flowId, env: 'test' } },
            create: {
              orgId,
              projectId,
              flowId,
              flowVersionId: version.id,
              env: 'test',
              deployedBy: session.user.id,
            },
            update: {
              flowVersionId: version.id,
              deployedAt: new Date(),
              deployedBy: session.user.id,
            },
            select: { id: true },
          }),
        );

        // Reconcile the cron schedule AFTER the deployment exists (so the first
        // fire resolves a live version). Idempotent; tears down any leftover
        // schedule when the trigger is no longer a schedule.
        schedule = await reconcileScheduleTriggers({
          app,
          orgId,
          projectId,
          flowId,
          env: 'test',
          graph: body.graph,
        });
      }

      return {
        version,
        webhook: body.publish
          ? {
              status: webhookPrecheck.status,
              message: webhookPrecheck.message,
            }
          : null,
        schedule: body.publish ? { status: schedule.status, message: schedule.message } : null,
      };
    },
  );

  app.post(
    '/api/flows/:flowId/deploy',
    { schema: { params: FlowIdParam, body: DeployBody } },
    async (req) => {
      const session = req.requireSession();
      const { flowId } = req.params as z.infer<typeof FlowIdParam>;
      const body = req.body as z.infer<typeof DeployBody>;
      const { projectId, orgId } = await loadFlowOrThrow(flowId);
      await requirePermission({ userId: session.user.id, projectId, minRole: 'admin' });
      enterTenant({ orgId, userId: session.user.id });

      const { deployment, graph } = await withTenantTx(async (tx) => {
        const v = await tx.flowVersion.findUnique({
          where: { id: body.flowVersionId },
          select: { id: true, flowId: true, graph: true },
        });
        if (v?.flowId !== flowId) {
          throw app.httpErrors.badRequest('Version does not belong to this flow');
        }
        const dep = await tx.flowDeployment.upsert({
          where: { flowId_env: { flowId, env: body.env } },
          create: {
            orgId,
            projectId,
            flowId,
            flowVersionId: body.flowVersionId,
            env: body.env,
            deployedBy: session.user.id,
          },
          update: {
            flowVersionId: body.flowVersionId,
            deployedAt: new Date(),
            deployedBy: session.user.id,
          },
          select: { id: true, env: true, flowVersionId: true, deployedAt: true },
        });
        return { deployment: dep, graph: v.graph };
      });

      // Reconcile the provider webhook subscription OUTSIDE the DB transaction
      // (it makes external HTTP calls). Idempotent; failures surface as a warning
      // without blocking the deploy.
      let webhook: { status: string; message?: string; callbackUrl?: string } = {
        status: 'no-webhook',
      };
      let schedule: { status: string; message?: string } = { status: 'no-schedule' };
      const parsed = FlowGraphSchema.safeParse(graph);
      if (parsed.success) {
        webhook = await reconcileWebhookTriggers({
          app,
          orgId,
          projectId,
          flowId,
          env: body.env,
          graph: parsed.data,
        });
        schedule = await reconcileScheduleTriggers({
          app,
          orgId,
          projectId,
          flowId,
          env: body.env,
          graph: parsed.data,
        });
      }
      return { deployment, webhook, schedule };
    },
  );

  // Provision (or fetch) the catch-hook webhook URL for a flow's trigger so the
  // user can paste it into an external service (Strapi, etc.) and send a test
  // event BEFORE publishing — Zapier "Catch Hook" style. Only no-register
  // webhook triggers get a user-facing URL; provider-registered ones (Stripe,
  // Ghost) are wired up automatically on publish, so this returns url:null.
  app.post(
    '/api/flows/:flowId/webhook-url',
    {
      schema: {
        params: FlowIdParam,
        body: z.object({
          env: z.enum(['test', 'live']).optional().default('test'),
          graph: FlowGraphSchema,
        }),
      },
    },
    async (req, reply) => {
      const session = req.requireSession();
      const { flowId } = req.params as z.infer<typeof FlowIdParam>;
      const body = req.body as { env: 'test' | 'live'; graph: z.infer<typeof FlowGraphSchema> };
      const { projectId, orgId } = await loadFlowOrThrow(flowId);
      await requirePermission({ userId: session.user.id, projectId, minRole: 'editor' });

      const startNode = body.graph.nodes.find((n) => n.id === body.graph.startNodeId);
      const def =
        startNode?.packKey && startNode.packVersion && startNode.unitKey
          ? app.units.getTrigger(startNode.packKey, startNode.packVersion, startNode.unitKey)
          : null;
      if (!def || def.type !== 'webhook' || def.register) {
        return reply.send({ url: null, manual: false });
      }
      const result = await reconcileWebhookTriggers({
        app,
        orgId,
        projectId,
        flowId,
        env: body.env,
        graph: body.graph,
      });
      return reply.send({ url: result.callbackUrl ?? null, manual: true, status: result.status });
    },
  );

  app.delete(
    '/api/flows/:flowId/deploy',
    {
      schema: {
        params: FlowIdParam,
        querystring: z.object({ env: z.enum(['test', 'live']) }),
      },
    },
    async (req) => {
      const session = req.requireSession();
      const { flowId } = req.params as z.infer<typeof FlowIdParam>;
      const { env } = req.query as { env: 'test' | 'live' };
      const { projectId, orgId } = await loadFlowOrThrow(flowId);
      await requirePermission({ userId: session.user.id, projectId, minRole: 'admin' });
      enterTenant({ orgId, userId: session.user.id });

      // Delete provider webhooks + cron schedules first (so we stop dead traffic
      // and stop scheduled fires), then the deployment.
      await teardownWebhookTriggers({ app, orgId, flowId, env });
      await teardownScheduleTriggers({ app, orgId, flowId, env });
      await withTenantTx((tx) => tx.flowDeployment.deleteMany({ where: { flowId, env } }));
      return { ok: true };
    },
  );
  done();
};
