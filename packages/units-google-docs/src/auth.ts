import { defineOAuth2Provider } from '@ncb/sdk';

export const googleDocsOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Google Docs OAuth',
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
  scopes: [
    // Read + write Google Docs content (powers documents.get / batchUpdate / create)
    'https://www.googleapis.com/auth/documents',
    // Docs are Drive files — list/create/copy/upload + folder pickers + polling triggers
    'https://www.googleapis.com/auth/drive',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/userinfo.profile',
    'openid',
  ],
  pkce: true,
  tokenAuthMethod: 'client_secret_post',
  extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' },
  accountLabel: async (ctx) => {
    const res = await ctx.fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${ctx.accessToken}` },
    });
    const body = await res.json<{ name?: string; email?: string }>();
    const name = body.name?.trim();
    const email = body.email?.trim();
    if (name && email) return `${name} (${email})`;
    return email ?? name ?? 'Google account';
  },
});
