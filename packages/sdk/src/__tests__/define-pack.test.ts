import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { defineUnit } from '../define-unit.js';
import { defineTrigger } from '../define-trigger.js';
import { defineUnitPack } from '../define-pack.js';
import { isUnitPackDefinition } from '../types.js';
import { UnitDefinitionError } from '../errors.js';

const u = (key: string) =>
  defineUnit({
    key,
    displayName: key,
    category: 'utility',
    version: 1,
    inputs: z.object({}),
    outputs: z.object({}),
    // eslint-disable-next-line @typescript-eslint/require-await
    run: async () => ({}),
  });

describe('defineUnitPack', () => {
  it('roundtrips a valid pack', () => {
    const pack = defineUnitPack({
      key: 'utils',
      displayName: 'Utils',
      version: '1.0.0',
      units: [u('a'), u('b')],
    });
    expect(isUnitPackDefinition(pack)).toBe(true);
    expect(pack.units).toHaveLength(2);
  });

  it('rejects duplicate unit keys', () => {
    expect(() =>
      defineUnitPack({ key: 'utils', displayName: 'U', version: '1.0.0', units: [u('a'), u('a')] }),
    ).toThrow(UnitDefinitionError);
  });

  it('rejects invalid semver', () => {
    expect(() =>
      defineUnitPack({ key: 'utils', displayName: 'U', version: '1', units: [u('a')] }),
    ).toThrow(UnitDefinitionError);
  });

  it('rejects a non-trigger entry in triggers', () => {
    expect(() =>
      defineUnitPack({
        key: 'utils',
        displayName: 'U',
        version: '1.0.0',
        units: [u('a')],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        triggers: [{ key: 'fake' } as any],
      }),
    ).toThrow(UnitDefinitionError);
  });

  it('rejects duplicate trigger keys', () => {
    const t = defineTrigger({
      key: 'on_msg',
      displayName: 'On Msg',
      type: 'webhook',
      sampleSchema: z.object({}),
    });
    expect(() =>
      defineUnitPack({
        key: 'utils',
        displayName: 'U',
        version: '1.0.0',
        units: [u('a')],
        triggers: [t, t],
      }),
    ).toThrow(UnitDefinitionError);
  });
});
