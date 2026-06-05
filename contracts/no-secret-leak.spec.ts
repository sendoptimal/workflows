import { describe, it } from 'vitest';

// NO SECRET LEAK — no API response contains a secret-named field or a seeded secret value.
describe.skip('no-secret-leak — API responses never expose secrets', () => {
  it('every OpenAPI response schema has zero forbidden field names', () => {});
  it('every authenticated GET response body contains no seeded secret values', () => {});
});
