import { createHmac, timingSafeEqual } from 'node:crypto';
import { SignatureFormatError, SignatureMismatchError } from '../errors.js';

export type HmacAlgorithm = 'sha256' | 'sha1' | 'sha512';

export interface VerifyHmacOptions {
  secret: string;
  body: string | Uint8Array;
  /** The signature value extracted from the request header (raw hex or base64). */
  signature: string;
  algorithm?: HmacAlgorithm;
  /** 'hex' (default) or 'base64' — encoding of `signature`. */
  encoding?: 'hex' | 'base64';
}

/** Constant-time HMAC verification. Throws `SignatureMismatchError` on failure. */
export function verifyHmacSha256(opts: Omit<VerifyHmacOptions, 'algorithm'>): void {
  verifyHmac({ ...opts, algorithm: 'sha256' });
}

export function verifyHmac(opts: VerifyHmacOptions): void {
  const algorithm = opts.algorithm ?? 'sha256';
  const encoding = opts.encoding ?? 'hex';
  const expected = createHmac(algorithm, opts.secret).update(opts.body).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(opts.signature, encoding);
  } catch {
    throw new SignatureFormatError(`signature is not valid ${encoding}`);
  }
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw new SignatureMismatchError('HMAC signature mismatch');
  }
}

/**
 * Verify a Stripe `Stripe-Signature` header (format: `t=<ts>,v1=<sig>[,v1=<sig>...]`).
 * The signed payload is `${timestamp}.${body}`.
 */
export function verifyStripeSignature(opts: {
  secret: string;
  body: string;
  header: string;
  toleranceSeconds?: number;
  now?: () => number;
}): void {
  const parts = opts.header.split(',').map((p) => p.trim());
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq);
    const v = part.slice(eq + 1);
    if (k === 't') timestamp = v;
    else if (k === 'v1') signatures.push(v);
  }
  if (!timestamp || signatures.length === 0) {
    throw new SignatureFormatError('malformed Stripe-Signature header');
  }
  const tolerance = opts.toleranceSeconds ?? 300;
  const now = opts.now ? opts.now() : Math.floor(Date.now() / 1000);
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > tolerance) {
    throw new SignatureMismatchError('Stripe signature timestamp outside tolerance');
  }
  const expected = createHmac('sha256', opts.secret)
    .update(`${timestamp}.${opts.body}`)
    .digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  for (const sig of signatures) {
    let buf: Buffer;
    try {
      buf = Buffer.from(sig, 'hex');
    } catch {
      continue;
    }
    if (buf.length === expectedBuf.length && timingSafeEqual(buf, expectedBuf)) return;
  }
  throw new SignatureMismatchError('no matching Stripe signature');
}

/**
 * Verify a GitHub `X-Hub-Signature-256` header (format: `sha256=<hex>`).
 */
export function verifyGithubSignature(opts: {
  secret: string;
  body: string | Uint8Array;
  header: string;
}): void {
  if (!opts.header.startsWith('sha256=')) {
    throw new SignatureFormatError('expected GitHub signature header to start with sha256=');
  }
  verifyHmac({
    secret: opts.secret,
    body: opts.body,
    signature: opts.header.slice('sha256='.length),
    algorithm: 'sha256',
    encoding: 'hex',
  });
}
