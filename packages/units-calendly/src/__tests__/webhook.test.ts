import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { inviteeCreated } from '../triggers.js';

function calendlySig(key: string, t: string, body: string): string {
  return createHmac('sha256', key).update(`${t}.${body}`).digest('hex');
}

function getVerify() {
  const def = inviteeCreated;
  if (def.type !== 'webhook' || !def.verify)
    throw new Error('expected a webhook trigger with verify()');
  return def.verify;
}

describe('Calendly webhook verify()', () => {
  const key = 'sk_test_signing_key';
  // Current time — verify() now enforces a 300s replay tolerance, so a fixed
  // historical timestamp would be rejected as stale.
  const t = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ event: 'invitee.created', payload: { email: 'a@b.com' } });
  const verify = getVerify();

  it('accepts a correctly signed payload', () => {
    const sig = calendlySig(key, t, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'calendly-webhook-signature': `t=${t},v1=${sig}` },
        signingKey: key,
      }),
    ).toBe(true);
  });

  it('rejects a tampered body', () => {
    const sig = calendlySig(key, t, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(`${body} tampered`),
        headers: { 'calendly-webhook-signature': `t=${t},v1=${sig}` },
        signingKey: key,
      }),
    ).toBe(false);
  });

  it('rejects a wrong signing key', () => {
    const sig = calendlySig('attacker_key', t, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'calendly-webhook-signature': `t=${t},v1=${sig}` },
        signingKey: key,
      }),
    ).toBe(false);
  });

  it('rejects when there is no signing key', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'calendly-webhook-signature': `t=${t},v1=deadbeef` },
        signingKey: null,
      }),
    ).toBe(false);
  });

  it('rejects when the header is missing', () => {
    expect(verify({ rawBody: new TextEncoder().encode(body), headers: {}, signingKey: key })).toBe(
      false,
    );
  });

  it('rejects a stale timestamp (replay protection)', () => {
    const stale = '1700000000'; // Nov 2023 — well outside the 300s tolerance
    const sig = calendlySig(key, stale, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'calendly-webhook-signature': `t=${stale},v1=${sig}` },
        signingKey: key,
      }),
    ).toBe(false);
  });
});
