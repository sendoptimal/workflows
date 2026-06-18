/**
 * Canonical connection-credential shapes + safe accessors.
 *
 * The platform decrypts a stored credential and injects it as `ctx.connection`
 * for units, triggers, and webhook lifecycle hooks. Packs MUST read credentials
 * through these accessors rather than reaching into `ctx.connection` directly.
 *
 * Why this exists: the live worker loader and the builder's test-run loader have
 * historically returned *different* shapes (wrapped `{ kind, fields }` vs the
 * unwrapped fields; `accessToken` vs legacy `access_token`). Reading raw fields
 * meant a pack could send `Bearer undefined` in production while testing green in
 * the builder. These accessors are typed, tolerate every shape we've ever
 * emitted, and THROW a clear, actionable error instead of silently producing an
 * empty token — so a misconfigured or half-migrated credential fails loudly at
 * the call site instead of hitting the provider with no auth.
 */

/** OAuth2 credential as injected into `ctx.connection`. */
export interface OAuth2Connection {
  kind: 'oauth2';
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  scope: string | null;
  raw: Record<string, unknown>;
}

/** Non-OAuth credential (API key, basic, custom-header, hmac, sigv4). */
export interface FieldsConnection {
  kind: 'apikey' | 'basic' | 'custom-header' | 'hmac' | 'sigv4';
  fields: Record<string, unknown>;
}

export type ConnectionCredential = OAuth2Connection | FieldsConnection;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function firstNonEmptyString(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return c;
  }
  return undefined;
}

/**
 * Resolve the OAuth access token from a connection, tolerating every shape the
 * platform has emitted (`{ accessToken }`, `{ kind:'oauth2', accessToken }`, and
 * legacy snake_case at the top level or nested in `raw`).
 *
 * @throws if no access token can be found — never returns an empty string.
 */
export function getAccessToken(connection: unknown): string {
  const c = asRecord(connection);
  const raw = asRecord(c?.raw);
  const token = firstNonEmptyString(
    c?.accessToken,
    c?.access_token,
    raw?.accessToken,
    raw?.access_token,
  );
  if (!token) {
    throw new Error(
      'Connection is missing an OAuth access token. Reconnect the account in the flow editor.',
    );
  }
  return token;
}

/**
 * Read a single non-OAuth credential field by key, tolerating both the wrapped
 * `{ kind, fields: { … } }` shape and the unwrapped `{ … }` shape. Returns
 * `undefined` if absent or empty.
 */
export function getConnectionField(connection: unknown, key: string): string | undefined {
  const c = asRecord(connection);
  if (!c) return undefined;
  const fields = asRecord(c.fields) ?? c;
  const value = fields[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Like {@link getConnectionField} but throws a clear error when the field is
 * missing — so a misconfigured credential fails at the call site rather than
 * sending an empty value to the provider.
 *
 * @param label human-friendly field name for the error message (defaults to `key`).
 */
export function requireConnectionField(connection: unknown, key: string, label = key): string {
  const value = getConnectionField(connection, key);
  if (!value) {
    throw new Error(
      `Connection is missing required field "${label}". Re-enter the credential in the flow editor.`,
    );
  }
  return value;
}
