import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { newRecording } from '../triggers.js';

function sign(secretB64: string, id: string, ts: string, body: string): string {
  const key = Buffer.from(secretB64, 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
}

describe('Fathom webhook verify()', () => {
  const secretB64 = Buffer.from('fathom-webhook-key').toString('base64');
  const secret = `whsec_${secretB64}`;
  const id = 'msg_1';
  const ts = String(Math.floor(Date.now() / 1000)); // within the 5-min tolerance
  const body = JSON.stringify({ recording_id: 42, title: 'Standup' });

  function getVerify() {
    if (newRecording.type !== 'webhook' || !newRecording.verify)
      throw new Error('expected webhook verify()');
    return newRecording.verify;
  }
  const verify = getVerify();

  const headers = (sigBody: string) => ({
    'webhook-id': id,
    'webhook-timestamp': ts,
    'webhook-signature': sign(secretB64, id, ts, sigBody),
  });

  it('accepts a correctly signed payload', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: headers(body),
        signingKey: secret,
      }),
    ).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(`${body} x`),
        headers: headers(body),
        signingKey: secret,
      }),
    ).toBe(false);
  });

  it('rejects missing Svix headers', () => {
    expect(
      verify({ rawBody: new TextEncoder().encode(body), headers: {}, signingKey: secret }),
    ).toBe(false);
  });

  it('rejects when no signing key is stored', () => {
    expect(
      verify({ rawBody: new TextEncoder().encode(body), headers: headers(body), signingKey: null }),
    ).toBe(false);
  });
});

describe('Fathom dedupeKey()', () => {
  function getDedupe() {
    if (newRecording.type !== 'webhook' || !newRecording.dedupeKey)
      throw new Error('expected dedupeKey()');
    return newRecording.dedupeKey;
  }
  const dedupeKey = getDedupe();

  it('uses recording_id', () => {
    expect(dedupeKey({ recording_id: 42 })).toBe('42');
  });

  it('returns null when absent', () => {
    expect(dedupeKey({})).toBeNull();
    expect(dedupeKey(null)).toBeNull();
  });
});

describe('Fathom trigger is an isolated webhook with auto-register', () => {
  it('declares register/unregister, no connection scope', () => {
    expect(newRecording.type).toBe('webhook');
    if (newRecording.type !== 'webhook') return;
    expect(newRecording.webhookScope).toBeUndefined();
    expect(typeof newRecording.register).toBe('function');
    expect(typeof newRecording.unregister).toBe('function');
  });
});
