import { describe, it } from 'vitest';

// AUDIT-OR-DIE — every mutating handler writes exactly one audit_event
// in the same DB transaction as the change. Chaos sub-test: kill mid-handler,
// assert both rows or neither.
describe.skip('audit — mutating handlers always emit one audit_event atomically', () => {
  it('writes audit_event in same tx as the mutation', () => {});
  it('rolls back audit_event if the mutation fails', () => {});
});
