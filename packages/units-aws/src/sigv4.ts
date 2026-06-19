/**
 * AWS Signature Version 4 request signer (no AWS SDK).
 *
 * AWS auth isn't a static token — every request is signed with an HMAC chain
 * over a canonical representation of the request, scoped to a date/region/
 * service. We implement it with `node:crypto` (same in-process precedent as the
 * Postgres pack's native driver) so the pack stays self-contained on the stable
 * SDK surface — the platform already stores the `sigv4` credential kind.
 *
 * Algorithm: https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html
 *
 * Scope note: we sign `host`, `x-amz-date`, an optional `x-amz-security-token`
 * (temporary creds), plus any caller-supplied headers (e.g. `content-type`,
 * `x-amz-target`). The payload hash goes into the canonical request's final
 * line — we do NOT force an `x-amz-content-sha256` header (not required by the
 * JSON query services this pack targets), which also keeps the signer matching
 * AWS's published `get-vanilla` test vector exactly.
 */
import { createHash, createHmac } from 'node:crypto';

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** Present only for temporary (STS) credentials. */
  sessionToken?: string;
}

export interface SignParams {
  method: string;
  host: string;
  /** Canonical URI path. Default '/'. */
  path?: string;
  /** Canonical (sorted, encoded) query string. Default ''. */
  query?: string;
  body?: string | Uint8Array;
  region: string;
  service: string;
  credentials: AwsCredentials;
  /** Extra headers to sign + send (lowercased keys), e.g. content-type, x-amz-target. */
  headers?: Record<string, string>;
  /** Override the request timestamp (YYYYMMDD'T'HHMMSS'Z') — for deterministic tests. */
  amzDate?: string;
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * AWS `UriEncode` for one path segment: keep RFC-3986 unreserved bytes
 * (A-Za-z0-9-_.~), percent-encode everything else uppercase. `encodeURIComponent`
 * leaves `!*'()` unencoded, so we finish the job.
 */
function awsUriEncode(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!*'()]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Canonical URI: URI-encode each path segment, preserving `/` separators. For
 * non-S3 services AWS re-encodes the (already once-encoded) request path when
 * building its canonical request — i.e. the path is effectively double-encoded.
 * Applying this to a single-encoded path reproduces that, so a Lambda invoke by
 * function ARN (which contains ':') signs correctly. For `/` and unreserved-only
 * paths (Comprehend/SQS, the AWS get-vanilla vector) the output is unchanged.
 */
function canonicalUri(path: string): string {
  if (!path || path === '/') return '/';
  return path.split('/').map(awsUriEncode).join('/');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/** Current instant as an AWS amz-date (YYYYMMDD'T'HHMMSS'Z'). */
export function amzDateNow(): string {
  return new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
}

/**
 * Sign a request and return the headers to attach: `Authorization`, `X-Amz-Date`
 * and (for temporary creds) `X-Amz-Security-Token`. The caller sends these plus
 * whatever it passed in `headers` (Host is set by fetch from the URL).
 */
export function signRequest(p: SignParams): Record<string, string> {
  const path = p.path ?? '/';
  const query = p.query ?? '';
  const body = p.body ?? '';
  const amzDate = p.amzDate ?? amzDateNow();
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  // Headers to sign: host + x-amz-date + (security token) + caller headers.
  const signed: Record<string, string> = {
    host: p.host,
    'x-amz-date': amzDate,
  };
  if (p.credentials.sessionToken) signed['x-amz-security-token'] = p.credentials.sessionToken;
  for (const [k, v] of Object.entries(p.headers ?? {})) signed[k.toLowerCase()] = v.trim();

  const sortedKeys = Object.keys(signed).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${signed[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    p.method.toUpperCase(),
    canonicalUri(path),
    query,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const algorithm = 'AWS4-HMAC-SHA256';
  const scope = `${dateStamp}/${p.region}/${p.service}/aws4_request`;
  const stringToSign = [algorithm, amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmac(`AWS4${p.credentials.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, p.region);
  const kService = hmac(kRegion, p.service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization =
    `${algorithm} Credential=${p.credentials.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    Authorization: authorization,
    'X-Amz-Date': amzDate,
    ...(p.credentials.sessionToken ? { 'X-Amz-Security-Token': p.credentials.sessionToken } : {}),
  };
}
