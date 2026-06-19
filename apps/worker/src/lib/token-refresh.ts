/**
 * Minimal OAuth2 token refresh for the worker. This mirrors the pure broker
 * logic from the API but lives in the worker to avoid cross-app imports.
 */

export interface TokenRefreshInput {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenAuthMethod: 'client_secret_post' | 'client_secret_basic';
  /**
   * Hard timeout for the token POST (ms). Kept BELOW the refresh lease
   * (`LEASE_MS = 30s`) so a hung provider can't outlive the single-flight lock
   * and let another path double-POST a rotating refresh token. Default 20s.
   */
  timeoutMs?: number;
}

const DEFAULT_REFRESH_TIMEOUT_MS = 20_000;

export interface TokenRefreshResult {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null;
}

/**
 * Refresh failure with a permanent/transient classification. Callers must only
 * mark a connection `expired` when `permanent` is true — a transient 5xx / 429 /
 * network blip must NOT discard a still-valid refresh token.
 */
export class OAuth2RefreshError extends Error {
  readonly permanent: boolean;
  readonly status?: number;
  constructor(message: string, opts: { permanent: boolean; status?: number; cause?: unknown }) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'OAuth2RefreshError';
    this.permanent = opts.permanent;
    this.status = opts.status;
  }
}

// OAuth2 error codes that mean the grant is genuinely dead (RFC 6749 §5.2).
// Anything else (5xx, 429, network, ambiguous 4xx) is treated as transient so a
// healthy connection is never expired by a blip.
const PERMANENT_OAUTH_ERRORS = new Set(['invalid_grant', 'invalid_client', 'unauthorized_client']);

/**
 * Performs a `grant_type=refresh_token` request. Returns new tokens.
 * Throws {@link OAuth2RefreshError} on failure, classified permanent vs transient.
 */
export async function refreshOAuth2Token(input: TokenRefreshInput): Promise<TokenRefreshResult> {
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
  });

  if (input.tokenAuthMethod === 'client_secret_basic') {
    const creds = Buffer.from(`${input.clientId}:${input.clientSecret}`).toString('base64');
    headers.authorization = `Basic ${creds}`;
  } else {
    params.set('client_id', input.clientId);
    params.set('client_secret', input.clientSecret);
  }

  let res: Response;
  try {
    res = await globalThis.fetch(input.tokenUrl, {
      method: 'POST',
      headers,
      body: params.toString(),
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS),
    });
  } catch (err) {
    // Network failure or timeout (DNS, ECONNRESET, AbortError) — transient,
    // never expire a connection over a slow/hung provider.
    throw new OAuth2RefreshError(`Token refresh network error: ${String(err)}`, {
      permanent: false,
      cause: err,
    });
  }

  const text = await res.text();
  if (res.status < 200 || res.status >= 300) {
    // Permanent only when the provider explicitly says the grant is dead.
    let code: unknown;
    try {
      code = (JSON.parse(text) as Record<string, unknown>).error;
    } catch {
      code = undefined;
    }
    const permanent = typeof code === 'string' && PERMANENT_OAUTH_ERRORS.has(code);
    throw new OAuth2RefreshError(`Token refresh failed (${String(res.status)}): ${text}`, {
      permanent,
      status: res.status,
    });
  }

  const json = JSON.parse(text) as Record<string, unknown>;
  const accessToken = json.access_token;
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    // A 2xx with no token is a weird provider response, not proof the grant is
    // dead — treat as transient.
    throw new OAuth2RefreshError('Token refresh response missing access_token', {
      permanent: false,
    });
  }

  return {
    accessToken,
    refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
    expiresIn: typeof json.expires_in === 'number' ? json.expires_in : null,
  };
}
