import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyWebhookSignature, SAMPLE_CAP } from '../triggers.js';

describe('verifyWebhookSignature', () => {
  const body = Buffer.from('{"hello":"world"}');
  const secret = randomBytes(32);
  const sig = createHmac('sha256', secret).update(body).digest('hex');

  it('returns true when no secret is configured', () => {
    expect(verifyWebhookSignature(null, body, undefined)).toBe(true);
    expect(verifyWebhookSignature(null, body, 'anything')).toBe(true);
  });

  it('returns false when secret is set but no signature provided', () => {
    expect(verifyWebhookSignature(secret, body, undefined)).toBe(false);
  });

  it('accepts a valid HMAC-SHA256 hex signature', () => {
    expect(verifyWebhookSignature(secret, body, sig)).toBe(true);
  });

  it('rejects a wrong signature', () => {
    // Flip the last hex digit deterministically: replacing it with a fixed
    // char (e.g. '0') is flaky because the random secret's signature ends in
    // '0' ~1/16 of the time, making the "wrong" signature equal the real one.
    const wrong = sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');
    expect(verifyWebhookSignature(secret, body, wrong)).toBe(false);
  });

  it('rejects a wrong-length signature', () => {
    expect(verifyWebhookSignature(secret, body, 'abcd')).toBe(false);
  });

  it('rejects malformed hex without throwing', () => {
    expect(verifyWebhookSignature(secret, body, 'zzzz')).toBe(false);
  });

  it('rejects when body has been tampered with', () => {
    const tampered = Buffer.from('{"hello":"WORLD"}');
    expect(verifyWebhookSignature(secret, tampered, sig)).toBe(false);
  });
});

describe('SAMPLE_CAP', () => {
  it('caps at 10 to keep the data picker snappy', () => {
    expect(SAMPLE_CAP).toBe(10);
  });
});
