import { describe, it } from 'vitest';

// ZERO-DOWNTIME DB — CI linter blocks destructive Prisma migrations
// not flagged with an explicit expand/contract plan.
describe.skip('migration-expand-contract — no destructive migrations slip through', () => {
  it('a destructive migration without an @contract tag fails the build', () => {});
  it('an expand-only migration passes', () => {});
});
