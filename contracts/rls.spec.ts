import { describe, it } from 'vitest';

// TENANCY — RLS prevents cross-tenant reads.
// Phase 1: parametric test over every tenant-scoped table asserts
// `SET LOCAL app.current_org = 'A'` + SELECT returns zero org-B rows.
describe.skip('rls — every tenant-scoped table denies cross-tenant reads', () => {
  it('denies SELECT of org B rows when app.current_org = org A', () => {});
});
