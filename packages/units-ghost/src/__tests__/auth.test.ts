import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { mintAdminToken, adminApiBase } from '../ghost.js';

function decodeSegment(seg: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(seg, 'base64url').toString('utf8')) as Record<string, unknown>;
}

/** Split a JWT into its three segments, asserting all are present. */
function segments(token: string): { h: string; p: string; sig: string } {
  const [h, p, sig] = token.split('.');
  if (h === undefined || p === undefined || sig === undefined) {
    throw new Error(`expected a 3-segment JWT, got: ${token}`);
  }
  return { h, p, sig };
}

describe('mintAdminToken', () => {
  // A valid-looking Admin API key: id is 24 hex chars, secret is 64 hex chars.
  const id = 'a'.repeat(24);
  const secretHex = 'b'.repeat(64);
  const key = `${id}:${secretHex}`;
  const now = 1_700_000_000;

  it('builds a JWT with the documented header and claims', () => {
    const { h, p, sig } = segments(mintAdminToken(key, now));
    expect(decodeSegment(h)).toEqual({ alg: 'HS256', typ: 'JWT', kid: id });
    expect(decodeSegment(p)).toEqual({ iat: now, exp: now + 300, aud: '/admin/' });
    expect(sig.length).toBeGreaterThan(0);
  });

  it('signs with the hex-decoded secret over `${header}.${payload}` (HS256)', () => {
    const { h, p, sig } = segments(mintAdminToken(key, now));
    const expected = createHmac('sha256', Buffer.from(secretHex, 'hex'))
      .update(`${h}.${p}`)
      .digest('base64url');
    expect(sig).toBe(expected);
  });

  it("keeps exp within Ghost's 5-minute maximum", () => {
    const { p } = segments(mintAdminToken(key, now));
    const { exp, iat } = decodeSegment(p) as { exp: number; iat: number };
    expect(exp - iat).toBeLessThanOrEqual(300);
  });

  it('throws on a malformed key (no colon, or non-hex secret)', () => {
    expect(() => mintAdminToken('no-colon-here')).toThrow();
    expect(() => mintAdminToken('abc:nothex!!')).toThrow();
    expect(() => mintAdminToken(':' + secretHex)).toThrow();
  });
});

describe('adminApiBase', () => {
  it('appends the admin path to a bare site URL', () => {
    expect(adminApiBase('https://demo.ghost.io')).toBe('https://demo.ghost.io/ghost/api/admin');
    expect(adminApiBase('https://demo.ghost.io/')).toBe('https://demo.ghost.io/ghost/api/admin');
  });

  it('leaves a URL that already includes the api path intact', () => {
    expect(adminApiBase('https://demo.ghost.io/ghost/api/admin')).toBe(
      'https://demo.ghost.io/ghost/api/admin',
    );
    expect(adminApiBase('https://demo.ghost.io/ghost/api/admin/')).toBe(
      'https://demo.ghost.io/ghost/api/admin',
    );
  });
});
