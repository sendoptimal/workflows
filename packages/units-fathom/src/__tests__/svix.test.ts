import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { verifySvixSignature } from '../svix.js';

/** Build a valid Svix `webhook-signature` value for the given parts. */
function sign(secretB64: string, id: string, ts: string, body: string): string {
  const key = Buffer.from(secretB64, 'base64');
  const sig = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  return `v1,${sig}`;
}

describe('verifySvixSignature() (Fathom webhook scheme)', () => {
  const secretB64 = Buffer.from('super-secret-key-bytes').toString('base64');
  const secret = `whsec_${secretB64}`;
  const id = 'msg_123';
  const ts = '1700000000';
  const body = JSON.stringify({ event: 'new-meeting-content-ready' });
  const now = () => 1700000000; // align "now" with the timestamp

  it('accepts a correctly signed payload', () => {
    expect(
      verifySvixSignature({
        secret,
        id,
        timestamp: ts,
        signatureHeader: sign(secretB64, id, ts, body),
        body,
        now,
      }),
    ).toBe(true);
  });

  it('accepts when one of multiple signatures matches (rotation)', () => {
    const header = `v1,AAAA ${sign(secretB64, id, ts, body)}`;
    expect(
      verifySvixSignature({ secret, id, timestamp: ts, signatureHeader: header, body, now }),
    ).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(
      verifySvixSignature({
        secret,
        id,
        timestamp: ts,
        signatureHeader: sign(secretB64, id, ts, body),
        body: `${body} tampered`,
        now,
      }),
    ).toBe(false);
  });

  it('rejects a stale timestamp (replay)', () => {
    const stale = '1699990000'; // ~2.7h before "now"
    expect(
      verifySvixSignature({
        secret,
        id,
        timestamp: stale,
        signatureHeader: sign(secretB64, id, stale, body),
        body,
        now,
      }),
    ).toBe(false);
  });

  it('rejects when the secret differs', () => {
    const otherB64 = Buffer.from('different-key').toString('base64');
    expect(
      verifySvixSignature({
        secret: `whsec_${otherB64}`,
        id,
        timestamp: ts,
        signatureHeader: sign(secretB64, id, ts, body),
        body,
        now,
      }),
    ).toBe(false);
  });
});
