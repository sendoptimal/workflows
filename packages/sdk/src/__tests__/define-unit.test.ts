import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { defineUnit } from '../define-unit.js';
import { UNIT_BRAND, isUnitDefinition } from '../types.js';
import { UnitDefinitionError } from '../errors.js';

// eslint-disable-next-line @typescript-eslint/require-await
const makeRun = () => async () => ({});

describe('defineUnit', () => {
  it('returns a branded definition for a valid unit', () => {
    const u = defineUnit({
      key: 'my_unit',
      displayName: 'My Unit',
      category: 'utility',
      version: 1,
      inputs: z.object({ x: z.string() }),
      outputs: z.object({ ok: z.boolean() }),
      // eslint-disable-next-line @typescript-eslint/require-await
      run: async () => ({ ok: true }),
    });
    expect(u[UNIT_BRAND]).toBe(true);
    expect(isUnitDefinition(u)).toBe(true);
    expect(u.defaultVersion).toBe(1);
  });

  it('accepts a version array and resolves defaultVersion', () => {
    const u = defineUnit({
      key: 'multi',
      displayName: 'Multi',
      category: 'data',
      version: [1, 2, 3],
      defaultVersion: 2,
      inputs: z.object({}),
      outputs: z.object({}),
      run: makeRun(),
    });
    expect(u.defaultVersion).toBe(2);
  });

  it('falls back to the highest version when defaultVersion omitted', () => {
    const u = defineUnit({
      key: 'multi2',
      displayName: 'Multi2',
      category: 'data',
      version: [1, 2, 3],
      inputs: z.object({}),
      outputs: z.object({}),
      run: makeRun(),
    });
    expect(u.defaultVersion).toBe(3);
  });

  it('rejects an invalid key', () => {
    expect(() =>
      defineUnit({
        key: 'Bad-Key',
        displayName: 'X',
        category: 'utility',
        version: 1,
        inputs: z.object({}),
        outputs: z.object({}),
        run: makeRun(),
      }),
    ).toThrow(UnitDefinitionError);
  });

  it('rejects an empty version array', () => {
    expect(() =>
      defineUnit({
        key: 'x',
        displayName: 'X',
        category: 'utility',
        version: [],
        inputs: z.object({}),
        outputs: z.object({}),
        run: makeRun(),
      }),
    ).toThrow(UnitDefinitionError);
  });

  it('rejects a non-ascending version array', () => {
    expect(() =>
      defineUnit({
        key: 'x',
        displayName: 'X',
        category: 'utility',
        version: [2, 1],
        inputs: z.object({}),
        outputs: z.object({}),
        run: makeRun(),
      }),
    ).toThrow(UnitDefinitionError);
  });

  it('rejects defaultVersion not in the array', () => {
    expect(() =>
      defineUnit({
        key: 'x',
        displayName: 'X',
        category: 'utility',
        version: [1, 2],
        defaultVersion: 9,
        inputs: z.object({}),
        outputs: z.object({}),
        run: makeRun(),
      }),
    ).toThrow(UnitDefinitionError);
  });

  it('rejects a non-positive version number', () => {
    expect(() =>
      defineUnit({
        key: 'x',
        displayName: 'X',
        category: 'utility',
        version: 0,
        inputs: z.object({}),
        outputs: z.object({}),
        run: makeRun(),
      }),
    ).toThrow(UnitDefinitionError);
  });
});
