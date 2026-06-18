import { describe, it, expect } from 'vitest';
import { computeIdempotencyKey } from '../ctx/idempotency.js';

describe('computeIdempotencyKey', () => {
  it('is deterministic', () => {
    expect(computeIdempotencyKey('run-1', 'step-a', 1)).toBe(
      computeIdempotencyKey('run-1', 'step-a', 1),
    );
  });

  it('changes when any input changes', () => {
    const base = computeIdempotencyKey('run-1', 'step-a', 1);
    expect(computeIdempotencyKey('run-2', 'step-a', 1)).not.toBe(base);
    expect(computeIdempotencyKey('run-1', 'step-b', 1)).not.toBe(base);
    expect(computeIdempotencyKey('run-1', 'step-a', 2)).not.toBe(base);
  });

  it('returns a 64-char hex string', () => {
    expect(computeIdempotencyKey('r', 's', 1)).toMatch(/^[0-9a-f]{64}$/);
  });
});
