import { describe, expect, it, vi } from 'vitest';
import { defineOAuth2Provider } from '@ncb/sdk';
import {
  buildAuthorizeUrl,
  exchangeCode,
  generatePkce,
  generateState,
  OAuth2Error,
  parseTokenResponse,
  refreshToken,
  type FetchLike,
} from '../broker.js';

const provider = defineOAuth2Provider({
  key: 'oauth2',
  displayName: 'Test',
  authorizeUrl: 'https://example.com/auth',
  tokenUrl: 'https://example.com/token',
  scopes: ['read', 'write'],
  audience: 'aud-123',
  extraAuthorizeParams: { prompt: 'consent' },
});

const client = { clientId: 'cid', clientSecret: 'csec' };

describe('PKCE + state', () => {
  it('generatePkce produces an S256 challenge ≥43 chars', () => {
    const pair = generatePkce();
    expect(pair.method).toBe('S256');
    expect(pair.verifier.length).toBeGreaterThanOrEqual(43);
    expect(pair.challenge.length).toBeGreaterThanOrEqual(43);
    // Different runs produce different values
    expect(generatePkce().verifier).not.toBe(pair.verifier);
  });

  it('generateState is URL-safe base64 without padding', () => {
    const s = generateState();
    expect(s).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('buildAuthorizeUrl', () => {
  it('sets all required + provider params', () => {
    const pkce = generatePkce();
    const url = new URL(
      buildAuthorizeUrl({
        provider,
        clientId: 'cid',
        redirectUri: 'http://localhost/cb',
        state: 'st-1',
        pkce,
      }),
    );
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('cid');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost/cb');
    expect(url.searchParams.get('state')).toBe('st-1');
    expect(url.searchParams.get('scope')).toBe('read write');
    expect(url.searchParams.get('audience')).toBe('aud-123');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('code_challenge')).toBe(pkce.challenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('respects scope override', () => {
    const url = new URL(
      buildAuthorizeUrl({
        provider,
        clientId: 'cid',
        redirectUri: 'http://localhost/cb',
        state: 's',
        scopes: ['only:one'],
      }),
    );
    expect(url.searchParams.get('scope')).toBe('only:one');
  });

  it('omits code_challenge when provider opts out of PKCE', () => {
    const noPkce = defineOAuth2Provider({
      key: 'no',
      displayName: 'No PKCE',
      authorizeUrl: 'https://example.com/auth',
      tokenUrl: 'https://example.com/token',
      scopes: ['x'],
      pkce: false,
    });
    const url = new URL(
      buildAuthorizeUrl({
        provider: noPkce,
        clientId: 'c',
        redirectUri: 'http://localhost/cb',
        state: 's',
        pkce: generatePkce(),
      }),
    );
    expect(url.searchParams.has('code_challenge')).toBe(false);
  });
});

describe('parseTokenResponse', () => {
  it('parses a typical OAuth2 JSON body', () => {
    const t = parseTokenResponse(
      JSON.stringify({
        access_token: 'AT',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'RT',
        scope: 'read write',
        custom: 1,
      }),
    );
    expect(t.accessToken).toBe('AT');
    expect(t.tokenType).toBe('Bearer');
    expect(t.expiresIn).toBe(3600);
    expect(t.refreshToken).toBe('RT');
    expect(t.scope).toBe('read write');
    expect(t.raw.custom).toBe(1);
  });

  it('defaults missing optionals', () => {
    const t = parseTokenResponse(JSON.stringify({ access_token: 'AT' }));
    expect(t.tokenType).toBe('Bearer');
    expect(t.expiresIn).toBeNull();
    expect(t.refreshToken).toBeNull();
    expect(t.scope).toBeNull();
  });

  it('throws on missing access_token', () => {
    expect(() => parseTokenResponse(JSON.stringify({ token_type: 'Bearer' }))).toThrow(OAuth2Error);
  });

  it('throws on non-JSON', () => {
    expect(() => parseTokenResponse('not-json')).toThrow(/not valid JSON/);
  });
});

describe('exchangeCode + refreshToken', () => {
  it('exchangeCode POSTs to tokenUrl with grant_type=authorization_code', async () => {
    const fetchImpl = vi.fn<FetchLike>(() =>
      Promise.resolve({
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ access_token: 'AT', expires_in: 60 })),
      }),
    );
    const t = await exchangeCode({
      provider,
      client,
      redirectUri: 'http://localhost/cb',
      code: 'CODE',
      codeVerifier: 'VER',
      fetchImpl,
    });
    expect(t.accessToken).toBe('AT');
    expect(fetchImpl).toHaveBeenCalledOnce();
    const call = fetchImpl.mock.calls[0]!;
    const [url, init] = call;
    expect(url).toBe('https://example.com/token');
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(init.body).toContain('grant_type=authorization_code');
    expect(init.body).toContain('code=CODE');
    expect(init.body).toContain('code_verifier=VER');
    expect(init.body).toContain('client_id=cid');
    expect(init.body).toContain('client_secret=csec');
  });

  it('uses Basic auth when tokenAuthMethod is client_secret_basic', async () => {
    const basicProvider = defineOAuth2Provider({
      key: 'b',
      displayName: 'Basic',
      authorizeUrl: 'https://example.com/auth',
      tokenUrl: 'https://example.com/token',
      scopes: ['x'],
      tokenAuthMethod: 'client_secret_basic',
    });
    const fetchImpl = vi.fn<FetchLike>(() =>
      Promise.resolve({
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ access_token: 'AT' })),
      }),
    );
    await exchangeCode({
      provider: basicProvider,
      client,
      redirectUri: 'http://localhost/cb',
      code: 'C',
      fetchImpl,
    });
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(init.headers.authorization).toBe(
      `Basic ${Buffer.from('cid:csec').toString('base64')}`,
    );
    expect(init.body).not.toContain('client_secret=');
  });

  it('refreshToken sends grant_type=refresh_token', async () => {
    const fetchImpl = vi.fn<FetchLike>(() =>
      Promise.resolve({
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ access_token: 'AT2', refresh_token: 'RT2' })),
      }),
    );
    const t = await refreshToken({ provider, client, refreshToken: 'OLD', fetchImpl });
    expect(t.accessToken).toBe('AT2');
    expect(t.refreshToken).toBe('RT2');
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(init.body).toContain('grant_type=refresh_token');
    expect(init.body).toContain('refresh_token=OLD');
  });

  it('rethrows as OAuth2Error on non-2xx', async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve({ status: 400, text: () => Promise.resolve('invalid_grant') });
    await expect(
      exchangeCode({
        provider,
        client,
        redirectUri: 'http://localhost/cb',
        code: 'C',
        fetchImpl,
      }),
    ).rejects.toThrow(/Token endpoint returned 400/);
  });
});
