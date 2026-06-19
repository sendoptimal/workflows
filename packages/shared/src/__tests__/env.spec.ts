import { describe, expect, it } from 'vitest';
import { assertRequiredEnv, missingEnv, isProduction, type EnvRequirement } from '../index.js';

const REQ: EnvRequirement[] = [
  { name: 'A_VAR', description: 'first' },
  { name: 'B_VAR', description: 'second' },
];

describe('missingEnv', () => {
  it('reports vars that are unset or blank', () => {
    const missing = missingEnv(REQ, { A_VAR: 'set', B_VAR: '   ' });
    expect(missing).toHaveLength(1);
    expect(missing[0]).toContain('B_VAR');
  });

  it('reports nothing when all present', () => {
    expect(missingEnv(REQ, { A_VAR: 'x', B_VAR: 'y' })).toEqual([]);
  });
});

describe('assertRequiredEnv', () => {
  it('throws in production listing every missing var', () => {
    expect(() =>
      assertRequiredEnv(REQ, { service: 'api', production: true, env: {} }),
    ).toThrowError(/A_VAR[\s\S]*B_VAR/);
  });

  it('returns the missing list (no throw) outside production', () => {
    const missing = assertRequiredEnv(REQ, { service: 'api', production: false, env: {} });
    expect(missing).toHaveLength(2);
  });

  it('does not throw in production when everything is present', () => {
    expect(
      assertRequiredEnv(REQ, { service: 'api', production: true, env: { A_VAR: 'x', B_VAR: 'y' } }),
    ).toEqual([]);
  });
});

describe('isProduction', () => {
  it('is true only for NODE_ENV=production', () => {
    expect(isProduction('production')).toBe(true);
    expect(isProduction('development')).toBe(false);
    expect(isProduction(undefined)).toBe(false);
  });
});
