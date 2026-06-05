import { describe, it, expect } from 'vitest';
import { dealAdded } from '../triggers.js';

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

function getVerify() {
  const def = dealAdded;
  if (def.type !== 'webhook' || !def.verify) throw new Error('expected a webhook trigger with verify()');
  return def.verify;
}

describe('Pipedrive webhook verify() (HTTP Basic auth)', () => {
  const signingKey = 'ncb:secretpass'; // what register() persists as `user:pass`
  const verify = getVerify();
  const rawBody = new TextEncoder().encode('{}');

  it('accepts the matching Basic credentials', () => {
    expect(verify({ rawBody, headers: { authorization: basic('ncb', 'secretpass') }, signingKey })).toBe(true);
  });

  it('rejects a wrong password', () => {
    expect(verify({ rawBody, headers: { authorization: basic('ncb', 'nope') }, signingKey })).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verify({ rawBody, headers: {}, signingKey })).toBe(false);
  });

  it('rejects a non-Basic scheme', () => {
    expect(verify({ rawBody, headers: { authorization: 'Bearer xyz' }, signingKey })).toBe(false);
  });

  it('rejects when no signing key was stored', () => {
    expect(verify({ rawBody, headers: { authorization: basic('ncb', 'secretpass') }, signingKey: null })).toBe(false);
  });
});
