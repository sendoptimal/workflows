import { defineOAuth2Provider } from '@ncb/sdk';
import { TYPEFORM_API } from './typeform.js';

/**
 * Typeform OAuth 2.0 provider.
 * Docs:
 *   - Flow:   https://www.typeform.com/developers/get-started/applications/
 *   - Scopes: https://www.typeform.com/developers/get-started/scopes/
 *
 * Config notes:
 *   - **`offline`** scope is required to receive a refresh token; access tokens
 *     expire after ~1 week, so the refresher role rotates them automatically
 *     (it picks up any oauth2 connection with a refreshToken + expiresAt).
 *   - **`webhooks:write`** lets the triggers auto-register per-form webhooks.
 *   - `tokenAuthMethod: client_secret_post` — Typeform's token endpoint takes
 *     client_id/secret in the form body (not HTTP Basic).
 *   - **No PKCE** documented → confidential-client flow with client_secret.
 *
 * Client credentials are supplied by ops via env:
 *   NCB_OAUTH_TYPEFORM__CLIENT_ID / NCB_OAUTH_TYPEFORM__CLIENT_SECRET
 */
export const typeformOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Typeform',
  authorizeUrl: 'https://api.typeform.com/oauth/authorize',
  tokenUrl: 'https://api.typeform.com/oauth/token',
  scopes: [
    'forms:read',
    'responses:read',
    'webhooks:read',
    'webhooks:write',
    'accounts:read',
    'offline',
  ],
  pkce: false,
  tokenAuthMethod: 'client_secret_post',
  accountLabel: async (ctx) => {
    const res = await ctx.fetch(`${TYPEFORM_API}/me`, {
      headers: { Authorization: `Bearer ${ctx.accessToken}` },
    });
    const me = await res.json<{ alias?: string; email?: string }>();
    if (me.alias && me.email) return `${me.alias} (${me.email})`;
    return me.email ?? me.alias ?? 'Typeform account';
  },
});
