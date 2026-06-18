import { describe, it, expect } from 'vitest';
import { getAccessToken, getConnectionField, requireConnectionField } from '@ncb/sdk';

/**
 * CREDENTIAL SAFETY — the connection accessors must resolve every credential
 * shape the platform has ever injected into `ctx.connection`, and must throw
 * (never return an empty value) when a credential is missing. This is the
 * safety net that makes "Bearer undefined" and builder-vs-live shape drift
 * impossible regardless of which loader produced the credential.
 */

describe('getAccessToken — resolves every OAuth shape', () => {
  it('reads the canonical API payload ({ kind, accessToken, raw })', () => {
    expect(
      getAccessToken({
        kind: 'oauth2',
        accessToken: 'tok_canonical',
        refreshToken: null,
        expiresAt: null,
        scope: null,
        raw: {},
      }),
    ).toBe('tok_canonical');
  });

  it('reads the legacy worker shape ({ accessToken } with no kind)', () => {
    expect(getAccessToken({ accessToken: 'tok_worker' })).toBe('tok_worker');
  });

  it('tolerates legacy snake_case at the top level', () => {
    expect(getAccessToken({ access_token: 'tok_snake' })).toBe('tok_snake');
  });

  it('tolerates a token nested in raw (snake or camel)', () => {
    expect(getAccessToken({ raw: { access_token: 'tok_raw_snake' } })).toBe('tok_raw_snake');
    expect(getAccessToken({ raw: { accessToken: 'tok_raw_camel' } })).toBe('tok_raw_camel');
  });

  it('prefers the canonical field over legacy fallbacks', () => {
    expect(
      getAccessToken({
        accessToken: 'primary',
        access_token: 'legacy',
        raw: { access_token: 'nested' },
      }),
    ).toBe('primary');
  });

  it('throws (never returns empty) when no token is present', () => {
    expect(() => getAccessToken({ kind: 'oauth2', refreshToken: null })).toThrow();
    expect(() => getAccessToken({ accessToken: '' })).toThrow();
    expect(() => getAccessToken(null)).toThrow();
    expect(() => getAccessToken(undefined)).toThrow();
    expect(() => getAccessToken('not-an-object')).toThrow();
  });
});

describe('getConnectionField / requireConnectionField — wrapped and unwrapped shapes', () => {
  it('reads the wrapped builder shape ({ kind, fields })', () => {
    expect(
      getConnectionField({ kind: 'apikey', fields: { secretKey: 'sk_test_123' } }, 'secretKey'),
    ).toBe('sk_test_123');
  });

  it('reads the unwrapped legacy worker shape ({ secretKey })', () => {
    expect(getConnectionField({ secretKey: 'sk_test_456' }, 'secretKey')).toBe('sk_test_456');
  });

  it('returns undefined for a missing or empty field', () => {
    expect(getConnectionField({ kind: 'apikey', fields: {} }, 'secretKey')).toBeUndefined();
    expect(
      getConnectionField({ kind: 'apikey', fields: { secretKey: '' } }, 'secretKey'),
    ).toBeUndefined();
    expect(getConnectionField(null, 'secretKey')).toBeUndefined();
  });

  it('requireConnectionField throws on a missing field, with the field label in the message', () => {
    expect(() =>
      requireConnectionField({ kind: 'apikey', fields: {} }, 'secretKey', 'Stripe secret key'),
    ).toThrow(/Stripe secret key/);
    expect(() => requireConnectionField({}, 'secretKey')).toThrow();
  });

  it('requireConnectionField returns the value when present in either shape', () => {
    expect(
      requireConnectionField({ kind: 'apikey', fields: { secretKey: 'sk_a' } }, 'secretKey'),
    ).toBe('sk_a');
    expect(requireConnectionField({ secretKey: 'sk_b' }, 'secretKey')).toBe('sk_b');
  });
});
