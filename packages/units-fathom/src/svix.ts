/**
 * Svix-style webhook signature verification (the scheme Fathom uses).
 *
 * Fathom signs deliveries with three headers:
 *   webhook-id, webhook-timestamp, webhook-signature
 * The signed content is `${id}.${timestamp}.${rawBody}`, HMAC-SHA256'd with the
 * webhook secret (the part after the `whsec_` prefix, base64-decoded to bytes),
 * base64-encoded. The `webhook-signature` header is a space-delimited list of
 * `v1,<base64sig>` entries (multiple during key rotation) — accept if any match.
 * A 5-minute timestamp tolerance guards against replay.
 *
 * Docs: https://developers.fathom.ai/webhooks (Svix verification scheme)
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface SvixVerifyInput {
  /** The stored webhook secret, e.g. `whsec_<base64>` (raw base64 also accepted). */
  secret: string;
  /** `webhook-id` header. */
  id: string;
  /** `webhook-timestamp` header (epoch seconds). */
  timestamp: string;
  /** `webhook-signature` header: space-delimited `v1,<base64>` entries. */
  signatureHeader: string;
  /** Raw request body, exactly as received. */
  body: string;
  /** Replay tolerance in seconds (default 300). */
  toleranceSeconds?: number;
  /** Override "now" (epoch seconds) for tests. */
  now?: () => number;
}

/** Verify a Svix-scheme signature. Returns false on any mismatch/format error. */
export function verifySvixSignature(input: SvixVerifyInput): boolean {
  const ts = Number(input.timestamp);
  if (!Number.isFinite(ts)) return false;
  const now = input.now ? input.now() : Math.floor(Date.now() / 1000);
  const tolerance = input.toleranceSeconds ?? 300;
  if (Math.abs(now - ts) > tolerance) return false;

  const rawSecret = input.secret.startsWith('whsec_')
    ? input.secret.slice('whsec_'.length)
    : input.secret;
  let key: Buffer;
  try {
    key = Buffer.from(rawSecret, 'base64');
  } catch {
    return false;
  }
  if (key.length === 0) return false;

  const signedContent = `${input.id}.${input.timestamp}.${input.body}`;
  const expected = createHmac('sha256', key).update(signedContent).digest();

  for (const part of input.signatureHeader.split(' ')) {
    if (!part) continue;
    const comma = part.indexOf(',');
    // Entries look like `v1,<base64>`; tolerate a bare `<base64>` too.
    const sigB64 = comma === -1 ? part : part.slice(comma + 1);
    let provided: Buffer;
    try {
      provided = Buffer.from(sigB64, 'base64');
    } catch {
      continue;
    }
    if (provided.length === expected.length && timingSafeEqual(provided, expected)) return true;
  }
  return false;
}
