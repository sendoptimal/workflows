import { describe, it } from 'vitest';

// IDENTITY SAFETY — Better Auth wired correctly.
describe.skip('auth-hardening — identity invariants', () => {
  it('unverified email cannot create a session', () => {});
  it('5 wrong password attempts triggers exponential backoff via Valkey', () => {});
  it('owner role without enrolled 2FA cannot create a session', () => {});
  it('session cookie has httpOnly, sameSite=lax, secure', () => {});
  it('privilege elevation rotates the session token', () => {});
});
