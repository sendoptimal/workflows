/**
 * Pure OAuth2 Authorization Code (+ PKCE + refresh) helpers.
 *
 * No HTTP framework, no DB, no global state — `exchangeCode` and
 * `refreshToken` take a `fetch` impl so tests can pass a stub. The api
 * routes glue this together with a state store and the connections service.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { OAuth2ProviderDefinition } from '@ncb/sdk';
import { NcbError } from '@ncb/shared';

export class OAuth2Error extends NcbError {
  constructor(message: string, code = 'OAUTH2_ERROR') {
    super(message, code);
  }
}

export interface OAuth2ClientCreds {
  clientId: string;
  clientSecret: string;
}

export interface OAuth2TokenResponse {
  accessToken: string;
  tokenType: string;
  expiresIn: number | null;
  refreshToken: string | null;
  scope: string | null;
  /** All non-standard fields the provider returned (passed through verbatim). */
  raw: Record<string, unknown>;
}

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: 'S256';
}

/** RFC 7636 §4.1: high-entropy verifier, 43–128 unreserved chars. */
export function generatePkce(byteLen = 32): PkcePair {
  const verifier = base64url(randomBytes(byteLen));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge, method: 'S256' };
}

export function generateState(byteLen = 16): string {
  return base64url(randomBytes(byteLen));
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface BuildAuthorizeUrlInput {
  provider: OAuth2ProviderDefinition;
  clientId: string;
  redirectUri: string;
  state: string;
  /** Override the provider's default scopes. */
  scopes?: readonly string[];
  pkce?: PkcePair;
}

export function buildAuthorizeUrl(input: BuildAuthorizeUrlInput): string {
  const url = new URL(input.provider.authorizeUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('state', input.state);
  const scopes = input.scopes ?? input.provider.scopes;
  if (scopes.length > 0) url.searchParams.set('scope', scopes.join(' '));
  if (input.provider.audience) url.searchParams.set('audience', input.provider.audience);
  for (const [k, v] of Object.entries(input.provider.extraAuthorizeParams ?? {})) {
    url.searchParams.set(k, v);
  }
  if ((input.provider.pkce ?? true) && input.pkce) {
    url.searchParams.set('code_challenge', input.pkce.challenge);
    url.searchParams.set('code_challenge_method', input.pkce.method);
  }
  return url.toString();
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; text: () => Promise<string> }>;

export interface ExchangeCodeInput {
  provider: OAuth2ProviderDefinition;
  client: OAuth2ClientCreds;
  redirectUri: string;
  code: string;
  codeVerifier?: string;
  fetchImpl: FetchLike;
}

export async function exchangeCode(input: ExchangeCodeInput): Promise<OAuth2TokenResponse> {
  const body: Record<string, string> = {
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
  };
  if (input.codeVerifier) body.code_verifier = input.codeVerifier;
  return postToken(input.provider, input.client, body, input.fetchImpl);
}

export interface RefreshTokenInput {
  provider: OAuth2ProviderDefinition;
  client: OAuth2ClientCreds;
  refreshToken: string;
  fetchImpl: FetchLike;
}

export async function refreshToken(input: RefreshTokenInput): Promise<OAuth2TokenResponse> {
  return postToken(
    input.provider,
    input.client,
    { grant_type: 'refresh_token', refresh_token: input.refreshToken },
    input.fetchImpl,
  );
}

async function postToken(
  provider: OAuth2ProviderDefinition,
  client: OAuth2ClientCreds,
  body: Record<string, string>,
  fetchImpl: FetchLike,
): Promise<OAuth2TokenResponse> {
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  const params = new URLSearchParams(body);
  if ((provider.tokenAuthMethod ?? 'client_secret_post') === 'client_secret_basic') {
    const creds = Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64');
    headers.authorization = `Basic ${creds}`;
  } else {
    params.set('client_id', client.clientId);
    params.set('client_secret', client.clientSecret);
  }
  if (provider.audience) params.set('audience', provider.audience);
  const res = await fetchImpl(provider.tokenUrl, {
    method: 'POST',
    headers,
    body: params.toString(),
  });
  const text = await res.text();
  if (res.status < 200 || res.status >= 300) {
    throw new OAuth2Error(
      `Token endpoint returned ${String(res.status)}: ${text}`,
      'OAUTH2_TOKEN_ERROR',
    );
  }
  return parseTokenResponse(text);
}

export function parseTokenResponse(text: string): OAuth2TokenResponse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Some legacy providers (Twitter v1) return urlencoded. We don't ship
    // OAuth1 support; reject loudly so the caller sees the real issue.
    throw new OAuth2Error('Token response is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null) {
    throw new OAuth2Error('Token response is not a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const accessToken = obj.access_token;
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new OAuth2Error('Token response missing access_token');
  }
  return {
    accessToken,
    tokenType: typeof obj.token_type === 'string' ? obj.token_type : 'Bearer',
    expiresIn: typeof obj.expires_in === 'number' ? obj.expires_in : null,
    refreshToken: typeof obj.refresh_token === 'string' ? obj.refresh_token : null,
    scope: typeof obj.scope === 'string' ? obj.scope : null,
    raw: obj,
  };
}
