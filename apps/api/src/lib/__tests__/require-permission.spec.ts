import { afterEach, describe, expect, it, vi } from 'vitest';

const project = { findUnique: vi.fn() };
const projectMember = { findUnique: vi.fn() };

vi.mock('@ncb/db', () => ({
  getPrismaClient: () => ({ project, projectMember }),
}));

const { requirePermission, ForbiddenError } = await import('../require-permission.js');

afterEach(() => {
  vi.clearAllMocks();
});

describe('requirePermission org scoping', () => {
  it('rejects when the project belongs to a different org', async () => {
    project.findUnique.mockResolvedValue({ orgId: 'org-OTHER' });
    projectMember.findUnique.mockResolvedValue({ role: 'admin' });
    await expect(
      requirePermission({ userId: 'u', projectId: 'p', minRole: 'viewer', orgId: 'org-MINE' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Should short-circuit before even checking membership.
    expect(projectMember.findUnique).not.toHaveBeenCalled();
  });

  it('rejects when the project does not exist', async () => {
    project.findUnique.mockResolvedValue(null);
    await expect(
      requirePermission({ userId: 'u', projectId: 'p', minRole: 'viewer', orgId: 'org-MINE' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('passes when org matches and role is sufficient', async () => {
    project.findUnique.mockResolvedValue({ orgId: 'org-MINE' });
    projectMember.findUnique.mockResolvedValue({ role: 'admin' });
    await expect(
      requirePermission({ userId: 'u', projectId: 'p', minRole: 'editor', orgId: 'org-MINE' }),
    ).resolves.toBe('admin');
  });

  it('skips the org check when orgId is omitted (backward compatible)', async () => {
    projectMember.findUnique.mockResolvedValue({ role: 'viewer' });
    await expect(
      requirePermission({ userId: 'u', projectId: 'p', minRole: 'viewer' }),
    ).resolves.toBe('viewer');
    expect(project.findUnique).not.toHaveBeenCalled();
  });

  it('rejects insufficient role even with a matching org', async () => {
    project.findUnique.mockResolvedValue({ orgId: 'org-MINE' });
    projectMember.findUnique.mockResolvedValue({ role: 'viewer' });
    await expect(
      requirePermission({ userId: 'u', projectId: 'p', minRole: 'admin', orgId: 'org-MINE' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
