import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { newResponse, partialResponse } from '../triggers.js';

/** Typeform-Signature: sha256=<base64 HMAC-SHA256 of raw body>. */
function tfSig(secret: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('base64');
}

function getVerify() {
  if (newResponse.type !== 'webhook' || !newResponse.verify)
    throw new Error('expected webhook verify()');
  return newResponse.verify;
}

describe('Typeform webhook verify()', () => {
  const secret = 's'.repeat(40);
  const body = JSON.stringify({ event_id: 'abc', event_type: 'form_response' });
  const verify = getVerify();

  it('accepts a correctly signed payload (base64)', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'typeform-signature': tfSig(secret, body) },
        signingKey: secret,
      }),
    ).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(`${body} x`),
        headers: { 'typeform-signature': tfSig(secret, body) },
        signingKey: secret,
      }),
    ).toBe(false);
  });

  it('rejects a hex-encoded signature (must be base64)', () => {
    const hex = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'typeform-signature': hex },
        signingKey: secret,
      }),
    ).toBe(false);
  });

  it('rejects a missing or unprefixed header', () => {
    expect(
      verify({ rawBody: new TextEncoder().encode(body), headers: {}, signingKey: secret }),
    ).toBe(false);
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'typeform-signature': 'deadbeef' },
        signingKey: secret,
      }),
    ).toBe(false);
  });

  it('rejects when no signing key is stored', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'typeform-signature': tfSig(secret, body) },
        signingKey: null,
      }),
    ).toBe(false);
  });
});

describe('Typeform dedupeKey()', () => {
  function getDedupe() {
    if (newResponse.type !== 'webhook' || !newResponse.dedupeKey)
      throw new Error('expected dedupeKey()');
    return newResponse.dedupeKey;
  }
  const dedupeKey = getDedupe();

  it('returns the event_id', () => {
    expect(dedupeKey({ event_id: 'LtWXD3crgy' })).toBe('LtWXD3crgy');
  });

  it('returns null when absent', () => {
    expect(dedupeKey({})).toBeNull();
    expect(dedupeKey(null)).toBeNull();
  });
});

describe('Typeform triggers are isolated webhooks', () => {
  it('declare register/unregister and no connection scope', () => {
    for (const t of [newResponse, partialResponse]) {
      expect(t.type).toBe('webhook');
      if (t.type !== 'webhook') continue;
      expect(t.webhookScope).toBeUndefined();
      expect(typeof t.register).toBe('function');
      expect(typeof t.unregister).toBe('function');
    }
  });
});
