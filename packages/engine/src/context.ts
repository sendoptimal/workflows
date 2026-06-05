import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import {
  computeIdempotencyKey,
  HttpAuthError,
  SsrfBlockedError,
  FetchTimeoutError,
  type KvStore,
  type Logger,
  type RunContext,
  type RunMode,
  type SafeFetch,
  type SafeFetchOptions,
  type SafeFetchResponse,
} from '@ncb/sdk';

/**
 * Builds the `RunContext` an MVP unit sees. Several capabilities are stubbed
 * with `throw`/`noop` impls in this slice and replaced as later slices land:
 *   - `fetch` → basic fetch impl (SSRF hardening lands in Phase 5)
 *   - `kv`    → Redis-backed flow-scoped KV (Slice 4)
 *   - `waitFor`/`sleep` → suspended-run machinery (later)
 *
 * Engine code (executor) calls this; unit code only ever sees the returned
 * `RunContext`.
 */

/**
 * Returns true if `ip` is in a range that must never be reachable from a
 * tenant workflow: loopback, RFC1918 private, link-local (incl. the cloud
 * metadata endpoint 169.254.169.254), CGNAT, and the IPv6 equivalents.
 */
function isBlockedIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const p = ip.split('.').map(Number);
    const [a = 0, b = 0] = p;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10/8, loopback
    if (a === 169 && b === 254) return true; // link-local + metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
    return false;
  }
  if (kind === 6) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    // IPv4-mapped (::ffff:a.b.c.d) — validate the embedded v4.
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v);
    if (mapped?.[1]) return isBlockedIp(mapped[1]);
    if (v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb'))
      return true; // fe80::/10 link-local
    if (v.startsWith('fc') || v.startsWith('fd')) return true; // fc00::/7 unique-local
    return false;
  }
  return false;
}

/**
 * Enforces SSRF policy for `url`: only http(s), and the resolved host must not
 * land on a private/loopback/link-local/metadata address (unless the caller
 * explicitly opts in via `allowPrivate`, e.g. for a self-hosted connector).
 * Throws {@link SsrfBlockedError} when blocked.
 *
 * Note: this resolves DNS up-front; the subsequent fetch re-resolves, so this
 * is best-effort against DNS-rebinding (acceptable for the MVP — pinning the
 * resolved IP is a later hardening).
 */
async function assertEgressAllowed(url: string, allowPrivate: boolean): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SsrfBlockedError(`invalid URL: ${url}`, url);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError(`blocked non-http(s) protocol: ${parsed.protocol}`, parsed.hostname);
  }
  if (allowPrivate) return;

  const host = parsed.hostname.replace(/^\[|\]$/g, ''); // strip IPv6 brackets
  if (isIP(host)) {
    if (isBlockedIp(host)) {
      throw new SsrfBlockedError(`blocked request to private/loopback IP ${host}`, host);
    }
    return;
  }
  // Hostname → resolve and validate every address it points at.
  let addrs: { address: string }[];
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    throw new SsrfBlockedError(`could not resolve host ${host}`, host);
  }
  for (const a of addrs) {
    if (isBlockedIp(a.address)) {
      throw new SsrfBlockedError(
        `host ${host} resolves to private/loopback IP ${a.address}`,
        host,
      );
    }
  }
}

/**
 * SafeFetch over globalThis.fetch with SSRF enforcement + hard timeout.
 */
const basicSafeFetch: SafeFetch = async (url: string, opts?: SafeFetchOptions): Promise<SafeFetchResponse> => {
  await assertEgressAllowed(url, opts?.allowPrivate ?? false);

  const controller = new AbortController();
  const timeoutMs = Math.min(opts?.timeoutMs ?? 30_000, 120_000);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  // Combine external signal + timeout signal
  const signal = opts?.signal
    ? AbortSignal.any([opts.signal, controller.signal])
    : controller.signal;

  try {
    const res = await globalThis.fetch(url, {
      method: opts?.method ?? 'GET',
      headers: opts?.headers,
      body: opts?.body as never,
      signal,
    });
    clearTimeout(timer);

    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => { responseHeaders[k] = v; });

    // Buffer body once for reuse across text/json/bytes
    const bodyBuffer = await res.arrayBuffer();
    const bodyBytes = new Uint8Array(bodyBuffer);

    // Auto-throw on 401 so the walker can attempt token refresh + retry
    if (res.status === 401) {
      const bodyText = new TextDecoder().decode(bodyBytes);
      throw new HttpAuthError(
        `HTTP 401 Unauthorized from ${url}: ${bodyText.slice(0, 200)}`,
        401,
      );
    }

    return {
      status: res.status,
      headers: responseHeaders,
      text: () => Promise.resolve(new TextDecoder().decode(bodyBytes)),
      json: <T>() => Promise.resolve(JSON.parse(new TextDecoder().decode(bodyBytes)) as T),
      bytes: () => Promise.resolve(bodyBytes),
    };
  } catch (err) {
    clearTimeout(timer);
    if (timedOut) {
      throw new FetchTimeoutError(`request to ${url} timed out after ${String(timeoutMs)}ms`);
    }
    throw err;
  }
};

const noopKv: KvStore = {
  get: () => Promise.resolve(null),
  set: () => Promise.resolve(),
  del: () => Promise.resolve(),
};

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface BuildContextArgs {
  runId: string;
  stepId: string;
  nodeId: string;
  attempt: number;
  mode: RunMode;
  inputs: unknown;
  connection?: unknown;
  abortSignal: AbortSignal;
  /** Flow-scoped KV store. Defaults to a no-op (state silently discarded) when absent. */
  kv?: KvStore;
  logger?: Logger;
  emit?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    msg: string,
    meta?: Record<string, unknown>,
  ) => void;
}

export function buildRunContext(args: BuildContextArgs): RunContext<unknown, unknown> {
  return {
    inputs: args.inputs,
    connection: args.connection,
    runId: args.runId,
    stepId: args.stepId,
    nodeId: args.nodeId,
    attempt: args.attempt,
    mode: args.mode,
    // The idempotency key MUST be identical across retry attempts of the same
    // step, otherwise a retried POST double-charges (Stripe etc.). `stepId` is
    // deterministic per (runId, nodeId) — see executor — and we deliberately
    // pin the attempt component to a constant so retries reuse the same key.
    idempotencyKey: computeIdempotencyKey(args.runId, args.stepId, 1),
    logger: args.logger ?? silentLogger,
    fetch: basicSafeFetch,
    kv: args.kv ?? noopKv,
    recordUsage: () => undefined,
    waitFor: () => Promise.reject(new Error('ctx.waitFor is not wired in engine MVP')),
    sleep: () => Promise.reject(new Error('ctx.sleep is not wired in engine MVP')),
    abortSignal: args.abortSignal,
    emit: args.emit ?? (() => undefined),
  };
}
