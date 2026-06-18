import { defineOAuth2Provider } from '@ncb/sdk';

export const gmailOAuth = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Gmail OAuth',
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
  scopes: [
    // Read, modify and label messages (powers the polling trigger + label/read actions)
    'https://www.googleapis.com/auth/gmail.modify',
    // Create drafts
    'https://www.googleapis.com/auth/gmail.compose',
    // Send mail
    'https://www.googleapis.com/auth/gmail.send',
    // Manage labels (list + apply)
    'https://www.googleapis.com/auth/gmail.labels',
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
    return email ?? name ?? 'Gmail account';
  },
});
