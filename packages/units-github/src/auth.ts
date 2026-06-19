import { defineOAuth2Provider } from '@ncb/sdk';
import { GITHUB_API_VERSION } from './github.js';

/**
 * GitHub OAuth App (user-to-server) provider.
 *
 * We use the classic **OAuth App** flow — NOT a GitHub App — because OAuth App
 * user tokens can create per-repo webhooks via `POST /repos/{o}/{r}/hooks`,
 * whereas GitHub App webhooks are a single app-level callback (doesn't fit the
 * per-trigger `/hooks/<publicId>` model).
 *
 * Docs:
 *   - Flow:   https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
 *   - Scopes: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps
 *
 * Notes that drove the config:
 *   - **No PKCE.** GitHub OAuth Apps use the confidential-client `client_secret`
 *     exchange; the authorize endpoint has no `code_challenge`. → `pkce: false`.
 *   - **Token format.** The token endpoint returns form-urlencoded by default;
 *     the platform's broker always sends `Accept: application/json`, so GitHub
 *     replies with JSON and the generic broker parses it. No pack work needed.
 *   - **Expiry/refresh.** OAuth App tokens are non-expiring with no refresh
 *     token unless the app opts into expiring tokens. The refresher role skips
 *     connections without an `expiresAt`/`refreshToken`, so this is automatic.
 *   - **`repo`** alone covers private-repo listing + webhook CRUD + issue/PR
 *     actions, and also grants read access to the user's notifications (the
 *     `notifications` scope is a strict subset). `read:org` enables org repo
 *     enumeration in the picker, and `gist` is required to create/list gists
 *     (the Create Gist action + New Gist trigger — `repo` does NOT cover gists).
 *
 * Client credentials are supplied by ops via env:
 *   NCB_OAUTH_GITHUB__CLIENT_ID / NCB_OAUTH_GITHUB__CLIENT_SECRET
 */
export const githubOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'GitHub',
  authorizeUrl: 'https://github.com/login/oauth/authorize',
  tokenUrl: 'https://github.com/login/oauth/access_token',
  scopes: ['repo', 'read:org', 'gist'],
  pkce: false,
  tokenAuthMethod: 'client_secret_post',
  accountLabel: async (ctx) => {
    const res = await ctx.fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
      },
    });
    const u = await res.json<{ login?: string; name?: string }>();
    if (u.name && u.login) return `${u.name} (@${u.login})`;
    return u.login ? `@${u.login}` : 'GitHub account';
  },
});
