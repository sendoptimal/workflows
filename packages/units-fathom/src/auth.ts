import { defineOAuth2Provider } from '@ncb/sdk';
import { FATHOM_API } from './fathom.js';

/**
 * Fathom OAuth 2.0 provider.
 * Docs: https://developers.fathom.ai/sdks/oauth , https://developers.fathom.ai/oauth
 *
 * Register an OAuth app at https://fathom.video/marketplace_applications/new to
 * get client credentials. Config notes:
 *   - **Token URL is documented & verified:** {FATHOM_API}/oauth2/token
 *     (client_secret_post; used for code exchange AND refresh — refresh tokens
 *     are returned, so the refresher role rotates them automatically).
 *   - **Scope:** `public_api` (the only documented scope).
 *   - **No PKCE** documented → confidential-client flow with client_secret.
 *
 *   ⚠️ AUTHORIZE URL IS A BEST GUESS. Fathom's docs only expose an SDK helper
 *   (`Fathom.getAuthorizationUrl`) and never print the raw authorize endpoint.
 *   We use the base-consistent `${FATHOM_API}/oauth2/authorize`; if Fathom's
 *   consent page lives elsewhere (e.g. on fathom.video), change this one line.
 *
 * Client credentials via env: NCB_OAUTH_FATHOM__CLIENT_ID / _CLIENT_SECRET
 */
export const fathomOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Fathom',
  authorizeUrl: `${FATHOM_API}/oauth2/authorize`,
  tokenUrl: `${FATHOM_API}/oauth2/token`,
  scopes: ['public_api'],
  pkce: false,
  tokenAuthMethod: 'client_secret_post',
});
