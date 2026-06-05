import { describe, expect, it } from 'vitest';
import { defineOAuth2Provider } from '@ncb/sdk';
import { createOAuth2ProviderRegistry } from '../provider-registry.js';

const provider = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Gmail',
  authorizeUrl: 'https://example.com/auth',
  tokenUrl: 'https://example.com/token',
  scopes: ['mail.read'],
});

describe('OAuth2ProviderRegistry', () => {
  it('round-trips a registration', () => {
    const reg = createOAuth2ProviderRegistry({ env: {} });
    reg.register('gmail', provider);
    expect(reg.get('gmail', 'oauth2')?.displayName).toBe('Gmail');
    expect(reg.get('gmail', 'missing')).toBeNull();
    expect(reg.get('other', 'oauth2')).toBeNull();
    expect(reg.list()).toHaveLength(1);
  });

  it('list preserves registration order even when overwritten', () => {
    const reg = createOAuth2ProviderRegistry({ env: {} });
    reg.register('a', { ...provider, key: 'p' });
    reg.register('b', { ...provider, key: 'p' });
    reg.register('a', { ...provider, key: 'p' }); // overwrite, not duplicate
    expect(reg.list().map((r) => r.packKey)).toEqual(['a', 'b']);
  });

  it('defaultClient reads NCB_OAUTH_<PACK>__CLIENT_{ID,SECRET}', () => {
    const reg = createOAuth2ProviderRegistry({
      env: {
        NCB_OAUTH_GMAIL__CLIENT_ID: 'cid-1',
        NCB_OAUTH_GMAIL__CLIENT_SECRET: 'csec-1',
      },
    });
    expect(reg.defaultClient('gmail')).toEqual({ clientId: 'cid-1', clientSecret: 'csec-1' });
    expect(reg.defaultClient('slack')).toBeNull();
  });

  it('defaultClient slugifies non-alphanumeric chars', () => {
    const reg = createOAuth2ProviderRegistry({
      env: {
        NCB_OAUTH_MY_PACK__CLIENT_ID: 'a',
        NCB_OAUTH_MY_PACK__CLIENT_SECRET: 'b',
      },
    });
    expect(reg.defaultClient('my-pack')).toEqual({ clientId: 'a', clientSecret: 'b' });
  });
});
