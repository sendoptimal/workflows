/**
 * Role-based access check for project-scoped routes.
 * Role hierarchy and role names are owned by `@ncb/shared`.
 */
import { getPrismaClient } from '@ncb/db';
import {
  NcbError,
  PROJECT_ROLES,
  hasProjectRole,
  type ProjectRole,
} from '@ncb/shared';

export class ForbiddenError extends NcbError {
  constructor(message = 'Forbidden') {
    super(message, 'FORBIDDEN', 403);
  }
}

export interface RequirePermissionInput {
  userId: string;
  projectId: string;
  minRole: ProjectRole;
}

export async function requirePermission({
  userId,
  projectId,
  minRole,
}: RequirePermissionInput): Promise<ProjectRole> {
  const prisma = getPrismaClient();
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
