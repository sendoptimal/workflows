/**
 * Engine-injected fetch contract. The engine provides an implementation that:
 *  - enforces SSRF policy (blocks RFC1918, link-local, metadata IPs, .internal DNS)
 *  - applies per-request timeout
 *  - honours `ctx.abortSignal`
 *  - emits a `step.fetch` event to the run log
 *
 * Authors NEVER import `node:fetch` or `undici` directly inside `run()` — the
 * isolated-vm sandbox blocks host modules anyway, so `ctx.fetch` is the only
 * reachable HTTP egress.
 */
export interface SafeFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** Per-request timeout in ms; engine enforces a hard upper bound. */
  timeoutMs?: number;
  /** Bypass SSRF for connections that explicitly allow private targets. */
  allowPrivate?: boolean;
  signal?: AbortSignal;
}

export interface SafeFetchResponse {
  status: number;
  headers: Record<string, string>;
  text: () => Promise<string>;
  json: <T = unknown>() => Promise<T>;
  bytes: () => Promise<Uint8Array>;
}

export type SafeFetch = (url: string, opts?: SafeFetchOptions) => Promise<SafeFetchResponse>;
