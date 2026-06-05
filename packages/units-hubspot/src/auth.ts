import { defineOAuth2Provider } from '@ncb/sdk';

/**
 * HubSpot OAuth 2.0 provider.
 * Docs: https://developers.hubspot.com/docs/api/working-with-oauth
 */
export const hubspotOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'HubSpot OAuth',
  authorizeUrl: 'https://app.hubspot.com/oauth/authorize',
  tokenUrl: 'https://api.hubapi.com/oauth/v1/token',
  scopes: ['crm.objects.contacts.read', 'crm.objects.contacts.write', 'crm.objects.deals.read', 'crm.objects.deals.write', 'crm.objects.companies.read', 'crm.objects.companies.write'],
  pkce: false, // HubSpot doesn't support PKCE
  tokenAuthMethod: 'client_secret_post',
  accountLabel: async (ctx) => {
    const res = await ctx.fetch(
      `https://api.hubapi.com/oauth/v1/access-tokens/${encodeURIComponent(ctx.accessToken)}`,
      { headers: { Authorization: `Bearer ${ctx.accessToken}` } },
    );
    const body = await res.json<{ user?: string; hub_domain?: string }>();
    const user = body.user?.trim();
    const hub = body.hub_domain?.trim();
    if (user && hub) return `${user} (${hub})`;
    return user ?? hub ?? 'HubSpot account';
  },
});
