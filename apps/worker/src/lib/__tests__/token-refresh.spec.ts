import { afterEach, describe, expect, it, vi } from 'vitest';
import { refreshOAuth2Token, OAuth2RefreshError } from '../token-refresh.js';

const base = {
  tokenUrl: 'https://provider.test/token',
  clientId: 'cid',
  clientSecret: 'secret',
  refreshToken: 'rt',
  tokenAuthMethod: 'client_secret_post' as const,
};

afterEach(() => {
  vi.restoreAllMocks();
});

function mockFetch(impl: typeof globalThis.fetch): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(impl);
}

describe('refreshOAuth2Token', () => {
  it('passes an AbortSignal so a hung provider cannot block forever', async () => {
    const spy = vi.fn(
      (_url: string | URL | Request, _opts?: RequestInit): Promise<Response> =>
        Promise.resolve(
          new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }), { status: 200 }),
        ),
    );
    vi.spyOn(globalThis, 'fetch').mockImplementation(spy);
    await refreshOAuth2Token(base);
    const opts = spy.mock.calls[0]?.[1];
    expect(opts?.signal).toBeInstanceOf(AbortSignal);
  });

  it('classifies a network/timeout failure as transient (never expire)', async () => {
    mockFetch(() => Promise.reject(new Error('AbortError')));
    await expect(refreshOAuth2Token(base)).rejects.toMatchObject({
      name: 'OAuth2RefreshError',
      permanent: false,
    });
  });

  it('classifies invalid_grant as permanent', async () => {
    mockFetch(() =>
      Promise.resolve(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })),
    );
    const err = await refreshOAuth2Token(base).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuth2RefreshError);
    expect((err as OAuth2RefreshError).permanent).toBe(true);
  });

  it('classifies a 500 as transient', async () => {
    mockFetch(() => Promise.resolve(new Response('boom', { status: 500 })));
    await expect(refreshOAuth2Token(base)).rejects.toMatchObject({ permanent: false });
  });

  it('returns rotated tokens on success', async () => {
    mockFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ access_token: 'at', refresh_token: 'rt2', expires_in: 3600 }),
          { status: 200 },
        ),
      ),
    );
    const out = await refreshOAuth2Token(base);
    expect(out).toEqual({ accessToken: 'at', refreshToken: 'rt2', expiresIn: 3600 });
  });
});
