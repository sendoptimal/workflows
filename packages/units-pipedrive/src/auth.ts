import { defineOAuth2Provider } from '@ncb/sdk';

/**
 * Pipedrive OAuth 2.0 provider.
 * Docs: https://pipedrive.readme.io/docs/marketplace-oauth-authorization
 */
export const pipedriveOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Pipedrive OAuth',
  authorizeUrl: 'https://oauth.pipedrive.com/oauth/authorize',
  tokenUrl: 'https://oauth.pipedrive.com/oauth/token',
  revokeUrl: 'https://oauth.pipedrive.com/oauth/revoke',
  // `users:read` powers the owner/user/follower pickers (GET /users); without it
  // those dropdowns 403. deals/contacts/activities cover deals/persons/orgs/
  // activities/notes; leads/products/projects each need their own scope (verified:
  // marketplace scope docs); webhooks:full is required to register subscriptions.
  scopes: [
    'deals:full',
    'contacts:full',
    'activities:full',
    'leads:full',
    'products:full',
    'projects:full',
    'users:read',
    'webhooks:full',
  ],
  pkce: false, // Pipedrive uses standard authorization code flow
  tokenAuthMethod: 'client_secret_basic',
  accountLabel: async (ctx) => {
    const base =
      typeof ctx.raw.api_domain === 'string' ? ctx.raw.api_domain : 'https://api.pipedrive.com';
    const res = await ctx.fetch(`${base.replace(/\/$/, '')}/v1/users/me`, {
      headers: { Authorization: `Bearer ${ctx.accessToken}` },
    });
    const body = await res.json<{ data?: { name?: string; email?: string } }>();
    const name = body.data?.name?.trim();
    const email = body.data?.email?.trim();
    if (name && email) return `${name} (${email})`;
    return email ?? name ?? 'Pipedrive account';
  },
});
