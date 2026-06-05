import { defineOAuth2Provider } from '@ncb/sdk';

/**
 * Calendly OAuth 2.0 provider.
 * Docs: https://developer.calendly.com/api-docs/d7755e2f9e5fe-get-access-token
 */
export const calendlyOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Calendly OAuth',
  authorizeUrl: 'https://auth.calendly.com/oauth/authorize',
  tokenUrl: 'https://auth.calendly.com/oauth/token',
  revokeUrl: 'https://auth.calendly.com/oauth/revoke',
  // 'default' grants read access to the user's Calendly data.
  // Required for all API calls including /users/me and /event_types.
  scopes: ['default'],
  pkce: true,
  tokenAuthMethod: 'client_secret_post',
  // Show the connected Calendly user as "Name (email)" in the connection list.
  accountLabel: async (ctx) => {
    const res = await ctx.fetch('https://api.calendly.com/users/me', {
      headers: { Authorization: `Bearer ${ctx.accessToken}` },
    });
    const body = await res.json<{ resource?: { name?: string; email?: string } }>();
    const name = body.resource?.name?.trim();
    const email = body.resource?.email?.trim();
    if (name && email) return `${name} (${email})`;
    return email ?? name ?? 'Calendly account';
  },
});
