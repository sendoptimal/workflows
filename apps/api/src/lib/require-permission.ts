/**
 * Role-based access check for project-scoped routes.
 * Role hierarchy and role names are owned by `@ncb/shared`.
 */
import { getPrismaClient } from '@ncb/db';
import { NcbError, PROJECT_ROLES, hasProjectRole, type ProjectRole } from '@ncb/shared';

export class ForbiddenError extends NcbError {
  constructor(message = 'Forbidden') {
    super(message, 'FORBIDDEN', 403);
  }
}

export interface RequirePermissionInput {
  userId: string;
  projectId: string;
  minRole: ProjectRole;
  /**
   * When provided, asserts the project belongs to this org. This is the
   * defense-in-depth org check that Postgres RLS would otherwise enforce at the
   * row level: without it, isolation rests solely on the project-membership
   * invariant, and a single missed `orgId` filter on a by-id lookup becomes a
   * cross-tenant leak. Callers that have the session's active org SHOULD pass
   * it. A project in a different org is reported as "not a member" so the check
   * never reveals that the project exists elsewhere.
   */
  orgId?: string;
}

export async function requirePermission({
  userId,
  projectId,
  minRole,
  orgId,
}: RequirePermissionInput): Promise<ProjectRole> {
  const prisma = getPrismaClient();
  if (orgId !== undefined) {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { orgId: true },
    });
    if (project?.orgId !== orgId) {
      throw new ForbiddenError('Not a member of this project');
    }
  }
  const member = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true },
  });
  if (!member) {
    throw new ForbiddenError('Not a member of this project');
  }
  const role = member.role as ProjectRole;
  if (!PROJECT_ROLES.includes(role) || !hasProjectRole(role, minRole)) {
    throw new ForbiddenError(`Requires ${minRole} role`);
  }
  return role;
}
