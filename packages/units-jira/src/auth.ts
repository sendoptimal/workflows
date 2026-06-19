import { defineOAuth2Provider } from '@ncb/sdk';

/**
 * Jira Cloud OAuth 2.0 (3LO).
 * Docs: https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/
 *
 * Flow specifics confirmed from the docs:
 *  - authorize host: https://auth.atlassian.com/authorize
 *  - token host:     https://auth.atlassian.com/oauth/token
 *  - `audience=api.atlassian.com` and `prompt=consent` are required on the
 *    authorize request.
 *  - `offline_access` must be in the scope list to receive a refresh token.
 *
 * Scopes (least-privilege for this pack's actions/triggers — no project admin):
 *  Classic (cover the platform REST API, /rest/api/3/*):
 *  - read:jira-work   view issues, comments, projects, JQL search
 *  - write:jira-work  create/edit issues, comments, transitions, links
 *  - read:jira-user   resolve assignable users for the assignee picker
 *  - offline_access   refresh tokens
 *  Granular Jira Software (REQUIRED for the Agile API, /rest/agile/1.0/*; the
 *  classic *:jira-work scopes do NOT authorize Agile endpoints — they 401):
 *  - read:board-scope:jira-software  list boards (loadBoards)
 *  - read:project:jira               also required to read boards
 *  - read:sprint:jira-software       list sprints (loadSprints)
 *  - write:sprint:jira-software      create_sprint + add_to_sprint (move issues)
 * Classic and granular scopes can be requested together in one consent.
 * Scope refs: https://developer.atlassian.com/cloud/jira/platform/scopes-for-oauth-2-3LO-and-forge-apps/
 *  and https://developer.atlassian.com/cloud/jira/software/scopes-for-oauth-2-3LO-and-forge-apps/
 *
 * NOTE: the access token is NOT bound to a site. Every API call must target
 * https://api.atlassian.com/ex/jira/<cloudId>/… where cloudId comes from the
 * accessible-resources endpoint. See jira.ts `resolveCloudId`.
 */
export const jiraOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Jira (Atlassian)',
  authorizeUrl: 'https://auth.atlassian.com/authorize',
  tokenUrl: 'https://auth.atlassian.com/oauth/token',
  scopes: [
    'read:jira-work',
    'write:jira-work',
    'read:jira-user',
    'read:board-scope:jira-software',
    'read:project:jira',
    'read:sprint:jira-software',
    'write:sprint:jira-software',
    'offline_access',
  ],
  pkce: true,
  tokenAuthMethod: 'client_secret_post',
  extraAuthorizeParams: { audience: 'api.atlassian.com', prompt: 'consent' },
  // Label the connection with the first accessible Jira site's URL.
  accountLabel: async (ctx) => {
    const res = await ctx.fetch('https://api.atlassian.com/oauth/token/accessible-resources', {
      headers: { Authorization: `Bearer ${ctx.accessToken}`, Accept: 'application/json' },
    });
    const sites = (await res.json<{ name?: string; url?: string }[]>()) ?? [];
    const site = sites[0];
    if (site?.url) return site.name ? `${site.name} (${site.url})` : site.url;
    return 'Jira site';
  },
});
