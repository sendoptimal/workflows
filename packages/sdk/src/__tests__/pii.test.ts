import { describe, it, expect } from 'vitest';
import { pii, parsePii } from '../pii.js';

describe('pii markers', () => {
  it('emits canonical PII:<tag> strings', () => {
    expect(pii('email')).toBe('PII:email');
    expect(pii('secret')).toBe('PII:secret');
  });

  it('roundtrips through parsePii', () => {
    expect(parsePii(pii('phone'))).toBe('phone');
  });

  it('returns null for non-PII describe strings', () => {
    expect(parsePii(undefined)).toBeNull();
    expect(parsePii('the user email')).toBeNull();
    expect(parsePii('PII:bogus')).toBeNull();
  });
});
