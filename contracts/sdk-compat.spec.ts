import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  defineUnit,
  defineTrigger,
  defineUnitPack,
  defineVersionedUnit,
  pii,
  computeIdempotencyKey,
  isUnitDefinition,
} from '@ncb/sdk';

// SDK STABILITY — every published unit pack type-checks + runs against
// the candidate SDK. Backed by @arethetypeswrong/cli post-MVP.
describe('sdk-compat — public surface is stable', () => {
  it('exports the four define-* factories', () => {
    expect(typeof defineUnit).toBe('function');
    expect(typeof defineTrigger).toBe('function');
    expect(typeof defineUnitPack).toBe('function');
    expect(typeof defineVersionedUnit).toBe('function');
  });

  it('pii() returns the canonical PII:<tag> marker', () => {
    expect(pii('email')).toBe('PII:email');
  });

  it('computeIdempotencyKey is deterministic', () => {
    expect(computeIdempotencyKey('r', 's', 1)).toBe(computeIdempotencyKey('r', 's', 1));
  });

  it('a minimal unit roundtrips through defineUnit + defineUnitPack', () => {
    const u = defineUnit({
      key: 'noop',
      displayName: 'No-op',
      category: 'utility',
      version: 1,
      inputs: z.object({}),
      outputs: z.object({ ok: z.boolean() }),
      // eslint-disable-next-line @typescript-eslint/require-await
      run: async () => ({ ok: true }),
    });
    expect(isUnitDefinition(u)).toBe(true);
    const pack = defineUnitPack({ key: 'demo', displayName: 'Demo', version: '0.1.0', units: [u] });
    expect(pack.units).toHaveLength(1);
  });
});

describe.skip('sdk-compat — published packs work against the candidate SDK', () => {
  it('every defineUnit example executes successfully', () => {});
  it('@arethetypeswrong/cli passes for the SDK package', () => {});
});
