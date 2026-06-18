/**
 * Project membership management + project rename.
 *
 *   GET    /api/projects/:projectId/members            (viewer+)  -> { members }
 *   POST   /api/projects/:projectId/members            (admin)    body { email, role }
 *   PATCH  /api/projects/:projectId/members/:userId    (admin)    body { role }
 *   DELETE /api/projects/:projectId/members/:userId    (admin)
 *   PATCH  /api/projects/:projectId                    (admin)    body { name }
 *
 * Adding a member looks up an EXISTING account by email (they must have signed
 * up). To let them actually reach the org's tenant data, we also ensure they
 * have an org `Member` row. Email-based invitations are a later feature.
 *
 * `ProjectMember` / `User` / `Member` are not RLS-tenanted, so these use the
 * plain client (matching `projects.ts`). Project rename touches the tenanted
 * `Project` table and goes through the tenant transaction.
 */
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { getPrismaClient, enterTenant, withTenantTx } from '@ncb/db';
import { requirePermission } from '../lib/require-permission.js';

const ProjectIdParam = z.object({ projectId: z.string().uuid() });
const MemberParams = z.object({
  projectId: z.string().uuid(),
  userId: z.string().uuid(),
});
const RoleSchema = z.enum(['admin', 'editor', 'viewer']);
const AddBody = z.object({ email: z.string().email(), role: RoleSchema });
const RoleBody = z.object({ role: RoleSchema });
const RenameBody = z.object({ name: z.string().min(1).max(120) });

async function loadProject(
  projectId: string,
): Promise<{ id: string; orgId: string; name: string; slug: string } | null> {
  const prisma = getPrismaClient();
  return prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, orgId: true, name: true, slug: true },
  });
}

export const projectMembersRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get(
    '/api/projects/:projectId/members',
    { schema: { params: ProjectIdParam } },
    async (req, reply) => {
      const session = req.requireSession();
      const { projectId } = req.params as z.infer<typeof ProjectIdParam>;
      const project = await loadProject(projectId);
      if (!project) return reply.notFound('Project not found');
      await requirePermission({ userId: session.user.id, projectId, minRole: 'viewer' });

      const prisma = getPrismaClient();
      const members = await prisma.projectMember.findMany({
        where: { projectId },
        select: { userId: true, role: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      });
      const users = await prisma.user.findMany({
        where: { id: { in: members.map((m) => m.userId) } },
        select: { id: true, name: true, email: true },
      });
      const byId = new Map(users.map((u) => [u.id, u]));
      return {
        members: members.map((m) => ({
          userId: m.userId,
          role: m.role,
          name: byId.get(m.userId)?.name ?? '',
          email: byId.get(m.userId)?.email ?? '',
          joinedAt: m.createdAt.toISOString(),
          isSelf: m.userId === session.user.id,
        })),
      };
    },
  );

  app.post(
    '/api/projects/:projectId/members',
    { schema: { params: ProjectIdParam, body: AddBody } },
    async (req, reply) => {
      const session = req.requireSession();
      const { projectId } = req.params as z.infer<typeof ProjectIdParam>;
      const { email, role } = req.body as z.infer<typeof AddBody>;
      const project = await loadProject(projectId);
      if (!project) return reply.notFound('Project not found');
      await requirePermission({ userId: session.user.id, projectId, minRole: 'admin' });

      const prisma = getPrismaClient();
      const user = await prisma.user.findUnique({
        where: { email },
        select: { id: true, name: true, email: true },
      });
      if (!user) {
        return reply
          .code(404)
          .send({ error: 'No account found with that email. Ask them to sign up first.' });
      }
      const existing = await prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId: user.id } },
        select: { userId: true },
      });
      if (existing) {
        return reply.code(409).send({ error: 'That user is already a member of this project.' });
      }

      // Ensure org membership so the added user can reach the tenant's data.
      const orgMember = await prisma.member.findFirst({
        where: { organizationId: project.orgId, userId: user.id },
        select: { id: true },
      });
      if (!orgMember) {
        await prisma.member.create({
          data: {
            id: randomUUID(),
            organizationId: project.orgId,
            userId: user.id,
            role: 'member',
            createdAt: new Date(),
          },
        });
      }
      await prisma.projectMember.create({ data: { projectId, userId: user.id, role } });

      return reply
        .code(201)
        .send({ member: { userId: user.id, name: user.name, email: user.email, role } });
    },
  );

  app.patch(
    '/api/projects/:projectId/members/:userId',
    { schema: { params: MemberParams, body: RoleBody } },
    async (req, reply) => {
      const session = req.requireSession();
      const { projectId, userId } = req.params as z.infer<typeof MemberParams>;
      const { role } = req.body as z.infer<typeof RoleBody>;
      const project = await loadProject(projectId);
      if (!project) return reply.notFound('Project not found');
      await requirePermission({ userId: session.user.id, projectId, minRole: 'admin' });

      const prisma = getPrismaClient();
      const target = await prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId } },
        select: { role: true },
      });
      if (!target) return reply.notFound('Member not found');

      if (target.role === 'admin' && role !== 'admin') {
        const adminCount = await prisma.projectMember.count({
          where: { projectId, role: 'admin' },
        });
        if (adminCount <= 1) {
          return reply.code(409).send({ error: 'Cannot demote the last admin of a project.' });
        }
      }
      await prisma.projectMember.update({
        where: { projectId_userId: { projectId, userId } },
        data: { role },
      });
      return { ok: true };
    },
  );

  app.delete(
    '/api/projects/:projectId/members/:userId',
    { schema: { params: MemberParams } },
    async (req, reply) => {
      const session = req.requireSession();
      const { projectId, userId } = req.params as z.infer<typeof MemberParams>;
      const project = await loadProject(projectId);
      if (!project) return reply.notFound('Project not found');
      await requirePermission({ userId: session.user.id, projectId, minRole: 'admin' });

      const prisma = getPrismaClient();
      const target = await prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId } },
        select: { role: true },
      });
      if (!target) return reply.notFound('Member not found');

      if (target.role === 'admin') {
        const adminCount = await prisma.projectMember.count({
          where: { projectId, role: 'admin' },
        });
        if (adminCount <= 1) {
          return reply.code(409).send({ error: 'Cannot remove the last admin of a project.' });
        }
      }
      await prisma.projectMember.delete({
        where: { projectId_userId: { projectId, userId } },
      });
      return { ok: true };
    },
  );

  app.patch(
    '/api/projects/:projectId',
    { schema: { params: ProjectIdParam, body: RenameBody } },
    async (req, reply) => {
      const session = req.requireSession();
      const { projectId } = req.params as z.infer<typeof ProjectIdParam>;
      const { name } = req.body as z.infer<typeof RenameBody>;
      const project = await loadProject(projectId);
      if (!project) return reply.notFound('Project not found');
      await requirePermission({ userId: session.user.id, projectId, minRole: 'admin' });

      enterTenant({ orgId: project.orgId, userId: session.user.id });
      const updated = await withTenantTx((tx) =>
        tx.project.update({
          where: { id: projectId },
          data: { name },
          select: { id: true, name: true, slug: true, orgId: true },
        }),
      );
      return { project: updated };
    },
  );

  done();
};
