/**
 * Project CRUD (list + create). Read uses memberships to scope; create
 * inserts Project + Environments(test, live) + ProjectMember(admin) atomically.
 */
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { enterTenant, getPrismaClient, withTenantTx } from '@ncb/db';

const ProjectInput = z.object({
  name: z.string().min(1).max(120),
  slug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
});

export const projectsRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get('/api/projects', async (req) => {
    const session = req.requireSession();
    const prisma = getPrismaClient();
    const memberships = await prisma.projectMember.findMany({
      where: { userId: session.user.id },
      select: { projectId: true, role: true },
    });
    if (memberships.length === 0) return { projects: [] };

    // The Project rows are tenanted, but a user may belong to projects in
    // different orgs (multi-org future). Group by orgId and enter each tenant.
    const projects = await prisma.project.findMany({
      where: { id: { in: memberships.map((m) => m.projectId) } },
      select: { id: true, orgId: true, name: true, slug: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    const roleByProject = new Map(memberships.map((m) => [m.projectId, m.role]));
    return {
      projects: projects.map((p) => ({ ...p, role: roleByProject.get(p.id) })),
    };
  });

  app.post(
    '/api/projects',
    { schema: { body: ProjectInput } },
    async (req) => {
      const session = req.requireSession();
      const body = req.body as z.infer<typeof ProjectInput>;
      const orgId =
        (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
      if (!orgId) throw app.httpErrors.badRequest('No active organization');
      enterTenant({ orgId, userId: session.user.id });

      const project = await withTenantTx(async (tx) => {
        const p = await tx.project.create({
          data: { orgId, name: body.name, slug: body.slug },
          select: { id: true, slug: true, name: true, orgId: true, createdAt: true },
        });
        await tx.projectMember.create({
          data: { projectId: p.id, userId: session.user.id, role: 'admin' },
        });
        await tx.environment.createMany({
          data: [
            { orgId, projectId: p.id, name: 'test' },
            { orgId, projectId: p.id, name: 'live' },
          ],
        });
        return p;
      });
      return { project };
    },
  );
  done();
};
