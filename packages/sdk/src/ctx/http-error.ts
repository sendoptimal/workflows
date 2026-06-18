/**
 * Shared helpers for turning a failed provider HTTP response into a clean,
 * user-facing error.
 *
 * Why this exists: the engine's SafeFetch only auto-throws on 401 (→
 * `HttpAuthError`); every other non-2xx response is returned as-is. A unit that
 * does `return res.json()` without checking the status therefore feeds the
 * provider's ERROR body into output validation, and the user sees a confusing
 * `engine.output_invalid` instead of what actually went wrong. The engine
 * preserves a thrown `Error.message` verbatim all the way to the UI, so the
 * right move is: check the status and throw a message that names the provider,
 * the HTTP status, and the provider's own error text.
 *
 * Usage:
 *   const res = await ctx.fetch(url, opts);
 *   await assertOk(res, { provider: 'Mailgun', action: 'send email' });
 *   return res.json();
 */
import type { SafeFetchResponse } from './fetch.js';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/**
 * Pull a human-readable message out of a parsed provider error body, covering
 * the shapes the common providers use:
 *   - `{ message }`                              (Mailgun, many REST APIs)
 *   - `{ error: "..." }`                         (simple APIs)
 *   - `{ error: { message, error_user_msg } }`   (Meta/Facebook, Stripe)
 *   - `{ error_description }`                     (OAuth token endpoints)
 *   - `{ errors: [ ... ] }`                       (validation-style APIs)
 */
function pickMessage(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  const o = asRecord(value);
  if (!o) return undefined;

  if (o.error !== undefined) {
    if (typeof o.error === 'string' && o.error.trim()) return o.error.trim();
    const e = asRecord(o.error);
    if (e && typeof e.message === 'string') {
      const detail = typeof e.error_user_msg === 'string' ? e.error_user_msg : undefined;
      return detail ? `${e.message} — ${detail}` : e.message;
    }
  }
  if (typeof o.message === 'string' && o.message.trim()) return o.message.trim();
  if (typeof o.error_description === 'string' && o.error_description.trim()) {
    return o.error_description.trim();
  }
  if (Array.isArray(o.errors) && o.errors.length > 0) {
    const parts = o.errors.map(pickMessage).filter((p): p is string => Boolean(p));
    if (parts.length > 0) return parts.join('; ');
  }
  return undefined;
}

/**
 * Best-effort extraction of a provider error message from a raw response body.
 * Falls back to the first 300 chars of the body when it isn't recognizable JSON.
 */
export function extractApiErrorMessage(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return '';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const msg = pickMessage(parsed);
    if (msg) return msg;
  } catch {
    /* not JSON — fall through to raw text */
  }
  return trimmed.slice(0, 300);
}

export interface AssertOkOptions {
  /** Provider/display name used in the error prefix, e.g. "Mailgun". */
  provider: string;
  /** Optional verb describing the attempted operation, e.g. "send email". */
  action?: string;
  /**
   * Optional hook to append provider-specific guidance based on the status and
   * raw body (e.g. "EU domains 401 on the US host — set Region = EU"). Return
   * `undefined` to add nothing.
   */
  hint?: (status: number, bodyText: string) => string | undefined;
}

/**
 * Throw a clean, user-facing Error if `res` is not a 2xx. On success returns the
 * same response so callers can read its body afterwards. Only reads the body on
 * the error path (so a successful response's body remains available to the unit).
 */
export async function assertOk(
  res: SafeFetchResponse,
  opts: AssertOkOptions,
): Promise<SafeFetchResponse> {
  if (res.status >= 200 && res.status < 300) return res;

  let bodyText = '';
  try {
    bodyText = await res.text();
  } catch {
    /* body already consumed or unreadable — status still informative */
  }
  const where = opts.action ? `${opts.provider} ${opts.action}` : opts.provider;
  const detail = extractApiErrorMessage(bodyText);
  const hint = opts.hint?.(res.status, bodyText);

  let message = `${where} failed (HTTP ${String(res.status)})`;
  if (detail) message += `: ${detail}`;
  if (hint) message += ` — ${hint}`;
  throw new Error(message);
}
