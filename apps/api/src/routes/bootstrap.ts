/**
 * POST /api/bootstrap — first-run helper for a freshly signed-up user.
 *
 * Idempotent: if the caller already has a project membership, returns that
 * project. Otherwise creates a personal Organization + Member row, sets it as
 * the active org on the current Session, then creates a "Default" Project
 * with `test` + `live` Environments and the caller as admin.
 *
 * Organization/Member/Session rows are owned by Better Auth — we write them
 * directly via Prisma rather than going through Better Auth's plugin API
 * because the portable `Auth` type doesn't expose plugin endpoints.
 */
import type { FastifyPluginCallback } from 'fastify';
import { randomUUID } from 'node:crypto';
import { enterTenant, getPrismaClient, withTenantTx } from '@ncb/db';

interface BootstrapResult {
  organizationId: string;
  projectId: string;
  projectSlug: string;
  envIds: { test: string; live: string };
}

export const bootstrapRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.post('/api/bootstrap', async (req): Promise<BootstrapResult> => {
    const session = req.requireSession();
    const prisma = getPrismaClient();

    let orgId =
      (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;

    if (!orgId) {
      const existingMember = await prisma.member.findFirst({
        where: { userId: session.user.id },
        select: { organizationId: true },
        orderBy: { createdAt: 'asc' },
      });
      if (existingMember) {
        orgId = existingMember.organizationId;
      } else {
        const slug = `personal-${session.user.id.slice(0, 8)}`;
        const created = await prisma.organization.create({
          data: {
            id: randomUUID(),
            name: `${session.user.name || 'Personal'} workspace`,
            slug,
            createdAt: new Date(),
          },
          select: { id: true },
        });
        await prisma.member.create({
          data: {
            id: randomUUID(),
            organizationId: created.id,
            userId: session.user.id,
            role: 'owner',
            createdAt: new Date(),
          },
        });
        orgId = created.id;
      }
      await prisma.session.update({
        where: { id: session.session.id },
        data: { activeOrganizationId: orgId },
      });
    }

    enterTenant({ orgId, userId: session.user.id });
    const activeOrgId = orgId;

    const result = await withTenantTx(async (tx): Promise<BootstrapResult> => {
      const existingMembership = await tx.projectMember.findFirst({
        where: { userId: session.user.id },
        select: { projectId: true },
      });
      if (existingMembership) {
        const project = await tx.project.findUniqueOrThrow({
          where: { id: existingMembership.projectId },
          select: { id: true, slug: true, orgId: true },
        });
        const envs = await tx.environment.findMany({
          where: { projectId: project.id },
          select: { id: true, name: true },
        });
        const test = envs.find((e) => e.name === 'test')?.id ?? '';
        const live = envs.find((e) => e.name === 'live')?.id ?? '';
        return {
          organizationId: project.orgId,
          projectId: project.id,
          projectSlug: project.slug,
          envIds: { test, live },
        };
      }

      const project = await tx.project.create({
        data: { orgId: activeOrgId, name: 'Default project', slug: 'default' },
        select: { id: true, slug: true },
      });
      await tx.projectMember.create({
        data: { projectId: project.id, userId: session.user.id, role: 'admin' },
      });
      const [test, live] = await Promise.all([
        tx.environment.create({
          data: { orgId: activeOrgId, projectId: project.id, name: 'test' },
          select: { id: true },
        }),
        tx.environment.create({
          data: { orgId: activeOrgId, projectId: project.id, name: 'live' },
          select: { id: true },
        }),
      ]);
      return {
        organizationId: activeOrgId,
        projectId: project.id,
        projectSlug: project.slug,
        envIds: { test: test.id, live: live.id },
      };
    });

    return result;
  });
  done();
};
