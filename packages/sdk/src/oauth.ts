/**
 * OAuth2 provider metadata declared by a unit pack. The api's connection
 * broker uses this to drive the generic OAuth2 (Authorization Code + PKCE
 * + refresh) flow without per-pack hand-rolled callbacks.
 *
 * Packs that need OAuth2 export `defineOAuth2Provider({...})` and include
 * the result in their pack definition's `oauthProviders` array.
 */

import type { SafeFetch } from './ctx/fetch.js';

export const OAUTH2_PROVIDER_BRAND: unique symbol = Symbol.for('ncb.sdk.oauth2Provider');

/** Context for `accountLabel` — fetch the connected account's human label. */
export interface OAuthAccountContext {
  /** The freshly-issued access token. */
  accessToken: string;
  /** Authenticated SafeFetch. */
  fetch: SafeFetch;
  /** Raw provider token-response fields. */
  raw: Record<string, unknown>;
}

export interface OAuth2ProviderDefinition {
  readonly [OAUTH2_PROVIDER_BRAND]: true;
  /** Pack-local key, e.g. `'oauth2'`. Routed via /api/oauth/start?providerKey=<packKey>:<key>. */
  key: string;
  /** Human label (shown in re-auth UI when refresh fails). */
  displayName: string;
  /** Authorization endpoint (browser redirect target). */
  authorizeUrl: string;
  /** Token endpoint (server-to-server). */
  tokenUrl: string;
  /** Optional revocation endpoint. */
  revokeUrl?: string;
  /** Default scope list — orgs MAY narrow via metadata at start time. */
  scopes: readonly string[];
  /** When true, append `&audience=...` to authorize + token requests (Auth0/Okta style). */
  audience?: string;
  /** Extra static query params for the authorize URL. */
  extraAuthorizeParams?: Readonly<Record<string, string>>;
  /**
   * PKCE on by default. Some legacy providers reject the `code_challenge`
   * parameter, in which case set `pkce: false`.
   */
  pkce?: boolean;
  /** Body content type for the token request. Default: `application/x-www-form-urlencoded`. */
  tokenAuthMethod?: 'client_secret_post' | 'client_secret_basic';
  /**
   * Fetch a human label for the connected account (e.g. "Jane Doe
   * (jane@acme.com)") shown next to the connection in the UI — like Zapier.
   * The pack owns the provider's "whoami" call.
   */
  accountLabel?: (ctx: OAuthAccountContext) => Promise<string>;
}

export interface DefineOAuth2ProviderInput {
  key: string;
  displayName: string;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  scopes: readonly string[];
  audience?: string;
  extraAuthorizeParams?: Readonly<Record<string, string>>;
  pkce?: boolean;
  tokenAuthMethod?: 'client_secret_post' | 'client_secret_basic';
  accountLabel?: (ctx: OAuthAccountContext) => Promise<string>;
}

export function defineOAuth2Provider(def: DefineOAuth2ProviderInput): OAuth2ProviderDefinition {
  return {
    [OAUTH2_PROVIDER_BRAND]: true,
    key: def.key,
    displayName: def.displayName,
    authorizeUrl: def.authorizeUrl,
    tokenUrl: def.tokenUrl,
    revokeUrl: def.revokeUrl,
    scopes: def.scopes,
    audience: def.audience,
    extraAuthorizeParams: def.extraAuthorizeParams,
    pkce: def.pkce ?? true,
    tokenAuthMethod: def.tokenAuthMethod ?? 'client_secret_post',
    ...(def.accountLabel ? { accountLabel: def.accountLabel } : {}),
  };
}

export function isOAuth2ProviderDefinition(x: unknown): x is OAuth2ProviderDefinition {
  return typeof x === 'object' && x !== null && OAUTH2_PROVIDER_BRAND in x;
}
