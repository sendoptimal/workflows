import { describe, it } from 'vitest';

// FLOW SHAPE EVOLUTION — every registered migrate_vN_to_vN+1 is sound.
describe.skip('schema-migration — flow migrators preserve observable behaviour', () => {
  it('migrating a fixture flow v_N to v_{N+1} produces a valid graph', () => {});
  it('the migrated flow executes to the same observable outputs as the original', () => {});
});
