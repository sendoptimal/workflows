import { describe, it } from 'vitest';

// OAUTH REFRESH — connections self-heal silently when access token expires.
describe.skip('oauth-refresh — expired tokens refresh transparently', () => {
  it('expired access token + valid refresh token: next step succeeds silently', () => {});
  it('expired refresh token: run fails with connection.expired and outbound webhook fires', () => {});
});
