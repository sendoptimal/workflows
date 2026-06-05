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
}

export interface TokenRefreshResult {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null;
}

/**
 * Performs a `grant_type=refresh_token` request. Returns new tokens.
 * Throws on failure (revoked token, network, provider error).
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

  const res = await globalThis.fetch(input.tokenUrl, {
    method: 'POST',
    headers,
    body: params.toString(),
  });

  const text = await res.text();
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Token refresh failed (${String(res.status)}): ${text}`);
  }

  const json = JSON.parse(text) as Record<string, unknown>;
  const accessToken = json.access_token;
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new Error('Token refresh response missing access_token');
  }

  return {
    accessToken,
    refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
    expiresIn: typeof json.expires_in === 'number' ? json.expires_in : null,
  };
}
