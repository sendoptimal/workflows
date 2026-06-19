import { z } from 'zod';
import { defineUnit, type SafeFetch, type SafeFetchOptions } from '@ncb/sdk';

const headersSchema = z.record(z.string(), z.string()).optional().meta({
  title: 'Headers',
  description: 'Optional HTTP headers to send with the request, as name/value pairs',
});
const querySchema = z.record(z.string(), z.string()).optional().meta({
  title: 'Query Parameters',
  description: 'Optional values appended to the URL as ?name=value pairs',
});
const bodySchema = z
  .union([z.string(), z.record(z.string(), z.unknown())])
  .optional()
  .meta({
    title: 'Request Body',
    description: 'Data to send in the request. Provide raw text or a JSON object',
  });
// Cap matches the platform SafeFetch egress ceiling (120s) so a declared value
// is honored exactly — never silently clamped to a smaller number at runtime.
const timeoutSchema = z.number().int().positive().max(120_000).default(30_000).meta({
  title: 'Timeout (ms)',
  description: 'How long to wait for a response before giving up, in milliseconds',
});

const outputs = z.object({
  status: z.number().int(),
  headers: z.record(z.string(), z.string()),
  body: z.unknown(),
  durationMs: z.number().int().nonnegative(),
});

function withQuery(url: string, query: Record<string, string> | undefined): string {
  if (!query) return url;
  const u = new URL(url);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  return u.toString();
}

function prepareBody(
  body: string | Record<string, unknown> | undefined,
  headers: Record<string, string> | undefined,
): { body: string | undefined; headers: Record<string, string> | undefined } {
  if (body === undefined) return { body: undefined, headers };
  if (typeof body === 'string') return { body, headers };
  const hasContentType = headers
    ? Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')
    : false;
  const merged: Record<string, string> = { ...(headers ?? {}) };
  if (!hasContentType) merged['content-type'] = 'application/json';
  return { body: JSON.stringify(body), headers: merged };
}

async function readBody(res: {
  headers: Record<string, string>;
  text: () => Promise<string>;
  json: <T>() => Promise<T>;
}): Promise<unknown> {
  const ct =
    Object.entries(res.headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
  if (ct.includes('application/json')) {
    try {
      return await res.json<unknown>();
    } catch {
      return await res.text();
    }
  }
  return res.text();
}

async function doFetch(
  fetchImpl: SafeFetch,
  url: string,
  opts: SafeFetchOptions,
): Promise<{ status: number; headers: Record<string, string>; body: unknown; durationMs: number }> {
  const started = Date.now();
  const res = await fetchImpl(url, opts);
  const body = await readBody(res);
  return { status: res.status, headers: res.headers, body, durationMs: Date.now() - started };
}

export const httpRequest = defineUnit({
  key: 'request',
  displayName: 'HTTP Request',
  category: 'developer',
  version: 1,
  inputs: z.object({
    url: z
      .string()
      .url()
      .meta({ title: 'URL', description: 'The full web address to send the request to' }),
    method: z
      .enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
      .default('GET')
      .meta({ title: 'Method', description: 'The HTTP method to use for the request' }),
    headers: headersSchema,
    query: querySchema,
    body: bodySchema,
    timeoutMs: timeoutSchema,
  }),
  outputs,
  run: async (ctx) => {
    const { url, method, headers, query, body, timeoutMs } = ctx.inputs;
    const prepared = prepareBody(body, headers);
    return doFetch(ctx.fetch, withQuery(url, query), {
      method,
      headers: prepared.headers,
      body: prepared.body,
      timeoutMs,
    });
  },
});

export const httpGet = defineUnit({
  key: 'get',
  displayName: 'HTTP GET',
  category: 'developer',
  version: 1,
  // GET is idempotent — safe to retry transient failures automatically. The
  // unit owns this default; a flow author can still override it per node.
  retry: { maxAttempts: 3, backoffMs: 500 },
  inputs: z.object({
    url: z
      .string()
      .url()
      .meta({ title: 'URL', description: 'The full web address to send the request to' }),
    headers: headersSchema,
    query: querySchema,
    timeoutMs: timeoutSchema,
  }),
  outputs,
  run: async (ctx) => {
    const { url, headers, query, timeoutMs } = ctx.inputs;
    return doFetch(ctx.fetch, withQuery(url, query), { method: 'GET', headers, timeoutMs });
  },
});

export const httpPost = defineUnit({
  key: 'post',
  displayName: 'HTTP POST',
  category: 'developer',
  version: 1,
  inputs: z.object({
    url: z
      .string()
      .url()
      .meta({ title: 'URL', description: 'The full web address to send the request to' }),
    body: bodySchema,
    headers: headersSchema,
    timeoutMs: timeoutSchema,
  }),
  outputs,
  run: async (ctx) => {
    const { url, body, headers, timeoutMs } = ctx.inputs;
    const prepared = prepareBody(body, headers);
    return doFetch(ctx.fetch, url, {
      method: 'POST',
      headers: prepared.headers,
      body: prepared.body,
      timeoutMs,
    });
  },
});
