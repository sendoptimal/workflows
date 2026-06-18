import { defineOAuth2Provider } from '@ncb/sdk';

export const googleFormsOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Google Forms OAuth',
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
  scopes: [
    // Read + WRITE form structure (forms.body supersedes the read-only scope;
    // the create/add-question/update/delete units all write, so the read-only
    // scope alone would 403 them).
    'https://www.googleapis.com/auth/forms.body',
    // Read form responses (for the polling trigger + response units).
    'https://www.googleapis.com/auth/forms.responses.readonly',
    // List the user's forms in the picker (Drive). Read-only metadata only.
    'https://www.googleapis.com/auth/drive.metadata.readonly',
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
