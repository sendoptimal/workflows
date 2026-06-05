/**
 * Pack-declared **non-OAuth** auth schemes — the credentials a user fills in
 * by hand for a connection (API keys, basic auth, custom-header, HMAC, etc.).
 * OAuth2 lives in `oauth.ts` because it has a totally different acquisition
 * flow (browser redirect + token exchange).
 *
 * A pack with API-key units exports something like:
 *
 *   defineAuthScheme({
 *     key: 'apiKey',
 *     displayName: 'API Key',
 *     type: 'apikey',
 *     fields: z.object({ apiKey: z.string().min(8) }),
 *   })
 *
 * The API serialises `fields` to JSON Schema and renders it in the
 * connection-create modal with the same SchemaForm the flow builder uses.
 */
import type { z } from 'zod';

export const AUTH_SCHEME_BRAND: unique symbol = Symbol.for('ncb.sdk.authScheme');

export type AuthSchemeType = 'apikey' | 'basic' | 'custom-header' | 'hmac' | 'sigv4';

export interface AuthSchemeDefinition<F extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly [AUTH_SCHEME_BRAND]: true;
  /** Pack-local key referenced by units via `auth.type`. */
  key: string;
  displayName: string;
  type: AuthSchemeType;
  /** Zod schema of the fields the user fills in. */
  fields: F;
  /** Optional short help text shown above the form. */
  description?: string;
}

export interface DefineAuthSchemeInput<F extends z.ZodTypeAny = z.ZodTypeAny> {
  key: string;
  displayName: string;
  type: AuthSchemeType;
  fields: F;
  description?: string;
}

export function defineAuthScheme<F extends z.ZodTypeAny>(
  def: DefineAuthSchemeInput<F>,
): AuthSchemeDefinition<F> {
  return {
    [AUTH_SCHEME_BRAND]: true,
    key: def.key,
    displayName: def.displayName,
    type: def.type,
    fields: def.fields,
    ...(def.description ? { description: def.description } : {}),
  };
}

export function isAuthSchemeDefinition(x: unknown): x is AuthSchemeDefinition {
  return typeof x === 'object' && x !== null && AUTH_SCHEME_BRAND in x;
}
