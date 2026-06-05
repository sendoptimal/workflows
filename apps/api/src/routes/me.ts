/**
 * Demonstration routes proving the auth + tenant + RBAC chain works:
 *   GET /api/me                           — auth-required; echoes session
 *   GET /api/projects/:projectId/me       — auth + project membership (viewer+)
 */
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { withTenantTx } from '@ncb/db';
import { requirePermission } from '../lib/require-permission.js';

export const meRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get('/api/me', (req) => {
    const session = req.requireSession();
    const activeOrgId =
      (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
    return {
      user: { id: session.user.id, email: session.user.email, name: session.user.name },
      activeOrganizationId: activeOrgId,
    };
  });

  app.get(
    '/api/projects/:projectId/me',
    { schema: { params: z.object({ projectId: z.string().uuid() }) } },
    async (req) => {
      const session = req.requireSession();
      const { projectId } = req.params as { projectId: string };
      const role = await requirePermission({
        userId: session.user.id,
        projectId,
        minRole: 'viewer',
      });
      // Verify the tenant transaction wrapper works end-to-end.
      const project = await withTenantTx((tx) =>
        tx.project.findUnique({ where: { id: projectId }, select: { id: true, name: true } }),
      );
      return { userId: session.user.id, projectId, role, project };
    },
  );
  done();
};
