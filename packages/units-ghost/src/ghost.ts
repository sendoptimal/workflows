/**
 * Ghost Admin API auth + request helpers.
 *
 * The Ghost Admin API does NOT use a static bearer token. Each request is
 * authenticated with a short-lived JWT minted from the integration's Admin API
 * key (`{id}:{secret}`), per https://docs.ghost.org/admin-api/#token-authentication:
 *   - header: { alg: 'HS256', typ: 'JWT', kid: <id> }
 *   - payload: { iat, exp (iat + 5min max), aud: '/admin/' }
 *   - signature: HMAC-SHA256 over `${header}.${payload}` using the secret
 *     decoded from hex to raw bytes.
 *   - sent as `Authorization: Ghost <jwt>`.
 *
 * Because the JWT lives 5 minutes, we mint a fresh one per request (in units,
 * triggers, and webhook lifecycle) rather than persisting it — so there is no
 * token to refresh and nothing for the worker's OAuth refresh to manage.
 */
import { createHmac } from 'node:crypto';
import { requireConnectionField } from '@ncb/sdk';

/** Ghost API version header value. Ghost serves older majors with a deprecation
 * warning rather than failing, so pinning the current major is safe. */
const ACCEPT_VERSION = 'v5.0';

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

/**
 * Mint a Ghost Admin API JWT from an `{id}:{secret}` Admin API key.
 * @throws if the key is malformed or the secret is not valid hex.
 */
export function mintAdminToken(
  adminApiKey: string,
  now: number = Math.floor(Date.now() / 1000),
): string {
  const sep = adminApiKey.indexOf(':');
  if (sep === -1) {
    throw new Error(
      'Ghost Admin API key must be in the form "id:secret". Copy it from your Custom Integration.',
    );
  }
  const id = adminApiKey.slice(0, sep);
  const secretHex = adminApiKey.slice(sep + 1);
  if (!id || !secretHex || !/^[0-9a-fA-F]+$/.test(secretHex)) {
    throw new Error('Ghost Admin API key is malformed — expected "id:hexsecret".');
  }
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid: id }));
  // exp must be within 5 minutes of iat per Ghost's spec.
  const payload = base64url(JSON.stringify({ iat: now, exp: now + 5 * 60, aud: '/admin/' }));
  const signingInput = `${header}.${payload}`;
  const signature = createHmac('sha256', Buffer.from(secretHex, 'hex'))
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${signature}`;
}

/**
 * Normalize the user-provided site/API URL into the Admin API base, e.g.
 * `https://demo.ghost.io` → `https://demo.ghost.io/ghost/api/admin`.
 * Tolerates a URL that already includes the `/ghost/api/...` path.
 */
export function adminApiBase(apiUrl: string): string {
  const trimmed = apiUrl.trim().replace(/\/+$/, '');
  if (trimmed.includes('/ghost/api/') || trimmed.endsWith('/ghost/api')) {
    return trimmed;
  }
  return `${trimmed}/ghost/api/admin`;
}

/** The connection shape this pack receives (API-key auth scheme). */
export interface GhostConnection {
  kind?: string;
  fields?: { adminApiKey?: string; apiUrl?: string; contentApiKey?: string };
}

/** Read + validate the Admin API key and base URL from a connection. */
export function adminCreds(connection: unknown): { token: string; base: string } {
  const adminApiKey = requireConnectionField(connection, 'adminApiKey', 'Ghost Admin API key');
  const apiUrl = requireConnectionField(connection, 'apiUrl', 'Ghost API URL');
  return { token: mintAdminToken(adminApiKey), base: adminApiBase(apiUrl) };
}

/** Authorization + version + JSON headers for an Admin API request. */
export function adminHeaders(token: string, json = true): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Ghost ${token}`,
    'Accept-Version': ACCEPT_VERSION,
  };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}
