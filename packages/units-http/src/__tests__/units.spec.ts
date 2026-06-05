import { describe, expect, it, vi } from 'vitest';
import type { RunContext, SafeFetch, SafeFetchOptions, SafeFetchResponse } from '@ncb/sdk';
import { httpRequest, httpGet, httpPost } from '../units.js';

function makeRes(over: Partial<SafeFetchResponse> = {}): SafeFetchResponse {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    text: () => Promise.resolve('{"ok":true}'),
    json: <T,>() => Promise.resolve({ ok: true } as T),
    bytes: () => Promise.resolve(new Uint8Array()),
    ...over,
  };
}

interface FetchCall {
  url: string;
  opts: SafeFetchOptions | undefined;
}

function makeFetch(res: SafeFetchResponse = makeRes()): { fetch: SafeFetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl: SafeFetch = (url, opts) => {
    calls.push({ url, opts });
    return Promise.resolve(res);
  };
  return { fetch: fetchImpl, calls };
}

function makeCtx<I>(inputs: I, fetchImpl: SafeFetch): RunContext<I> {
  return { inputs, fetch: fetchImpl } as unknown as RunContext<I>;
}

describe('httpRequest', () => {
  it('GETs with query params merged into the URL', async () => {
    const { fetch, calls } = makeFetch();
    const out = await httpRequest.run(
      makeCtx(
        httpRequest.inputs.parse({
          url: 'https://api.example.com/users',
          query: { page: '2' },
        }),
        fetch,
      ),
    );
    expect(calls[0]?.url).toBe('https://api.example.com/users?page=2');
    expect(calls[0]?.opts?.method).toBe('GET');
    expect(httpRequest.outputs.parse(out).status).toBe(200);
  });

  it('JSON-stringifies object body and defaults content-type to application/json', async () => {
    const { fetch, calls } = makeFetch();
    await httpRequest.run(
      makeCtx(
        httpRequest.inputs.parse({
          url: 'https://api.example.com/x',
          method: 'POST',
          body: { hello: 'world' },
        }),
        fetch,
      ),
    );
    expect(calls[0]?.opts?.body).toBe(JSON.stringify({ hello: 'world' }));
    expect(calls[0]?.opts?.headers?.['content-type']).toBe('application/json');
  });

  it('does NOT overwrite a user-supplied Content-Type header (case-insensitive)', async () => {
    const { fetch, calls } = makeFetch();
    await httpRequest.run(
      makeCtx(
        httpRequest.inputs.parse({
          url: 'https://api.example.com/x',
          method: 'POST',
          body: { hello: 'world' },
          headers: { 'Content-Type': 'application/vnd.api+json' },
        }),
        fetch,
      ),
    );
    const hdrs = calls[0]?.opts?.headers ?? {};
    expect(hdrs['Content-Type']).toBe('application/vnd.api+json');
    expect(hdrs['content-type']).toBeUndefined();
  });

  it('passes a string body through unchanged', async () => {
    const { fetch, calls } = makeFetch();
    await httpRequest.run(
      makeCtx(
        httpRequest.inputs.parse({
          url: 'https://api.example.com/x',
          method: 'POST',
          body: 'raw',
        }),
        fetch,
      ),
    );
    expect(calls[0]?.opts?.body).toBe('raw');
  });

  it('decodes JSON response when content-type is application/json', async () => {
    const { fetch } = makeFetch();
    const out = await httpRequest.run(
      makeCtx(httpRequest.inputs.parse({ url: 'https://api.example.com/x' }), fetch),
    );
    expect(out.body).toEqual({ ok: true });
  });

  it('returns text body for non-JSON content-type', async () => {
    const { fetch } = makeFetch(
      makeRes({ headers: { 'content-type': 'text/plain' }, text: () => Promise.resolve('hello') }),
    );
    const out = await httpRequest.run(
      makeCtx(httpRequest.inputs.parse({ url: 'https://api.example.com/x' }), fetch),
    );
    expect(out.body).toBe('hello');
  });
});

describe('httpGet / httpPost convenience wrappers', () => {
  it('httpGet forces method GET', async () => {
    const { fetch, calls } = makeFetch();
    await httpGet.run(
      makeCtx(httpGet.inputs.parse({ url: 'https://api.example.com/x' }), fetch),
    );
    expect(calls[0]?.opts?.method).toBe('GET');
  });

  it('httpPost forces method POST and stringifies object bodies', async () => {
    const { fetch, calls } = makeFetch();
    await httpPost.run(
      makeCtx(
        httpPost.inputs.parse({ url: 'https://api.example.com/x', body: { a: 1 } }),
        fetch,
      ),
    );
    expect(calls[0]?.opts?.method).toBe('POST');
    expect(calls[0]?.opts?.body).toBe(JSON.stringify({ a: 1 }));
  });
});

describe('input validation', () => {
  it('rejects an invalid URL', () => {
    expect(() => httpRequest.inputs.parse({ url: 'not-a-url' })).toThrow();
  });

  it('rejects timeoutMs > 300_000', () => {
    expect(() => httpRequest.inputs.parse({ url: 'https://x.test/', timeoutMs: 400_000 })).toThrow();
  });

  it('vi is loaded (sanity)', () => {
    expect(typeof vi.fn).toBe('function');
  });
});
