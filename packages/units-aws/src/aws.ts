/**
 * Shared AWS request helper: read SigV4 credentials from the connection, sign,
 * POST an AWS JSON 1.1 request, and surface AWS errors cleanly.
 *
 * AWS JSON services (Comprehend, Transcribe) are all `POST /` to
 * `{service}.{region}.amazonaws.com` with `Content-Type: application/x-amz-json-1.1`
 * and an `X-Amz-Target` header naming the operation.
 */
import { z } from 'zod';
import {
  assertOk,
  extractApiErrorMessage,
  getConnectionField,
  requireConnectionField,
} from '@ncb/sdk';
import type { SafeFetch } from '@ncb/sdk';
import { signRequest, type AwsCredentials } from './sigv4.js';

/**
 * Optional per-unit region override. Lets one AWS connection (one set of keys)
 * drive any region — the builder stays smart without forcing a connection per
 * region. Falls back to the connection's region when empty.
 */
export const regionInput = z.string().optional().meta({
  title: 'Region',
  description:
    "Override the connection's default region (e.g. us-west-2). Leave empty to use the connection's region.",
});

interface ResolvedCreds extends AwsCredentials {
  region: string;
}

/** Read AWS credentials + region from the connection. */
export function awsCreds(connection: unknown): ResolvedCreds {
  const sessionToken = getConnectionField(connection, 'sessionToken');
  return {
    accessKeyId: requireConnectionField(connection, 'accessKeyId', 'AWS access key ID'),
    secretAccessKey: requireConnectionField(connection, 'secretAccessKey', 'AWS secret access key'),
    region: requireConnectionField(connection, 'region', 'AWS region'),
    ...(sessionToken ? { sessionToken } : {}),
  };
}

/** AWS JSON error bodies are `{ __type, message|Message }`; surface the type too. */
function awsHint(status: number, bodyText: string): string | undefined {
  let type: string | undefined;
  try {
    const t = (JSON.parse(bodyText) as { __type?: unknown }).__type;
    if (typeof t === 'string') type = t.split('#').pop();
  } catch {
    /* not JSON */
  }
  if (status === 403) {
    return `${type ?? 'AccessDenied'} — check the IAM permissions and that the connection's region matches the service.`;
  }
  return type;
}

export interface AwsJsonRequest {
  fetch: SafeFetch;
  connection: unknown;
  /** AWS service name used for the host + the SigV4 service scope. */
  service: string;
  /** The X-Amz-Target header value (e.g. Comprehend_20171127.DetectSentiment). */
  target: string;
  payload: unknown;
  /**
   * AWS JSON protocol version. Comprehend/Transcribe use `1.1`; SQS uses `1.0`.
   * Defaults to `1.1`.
   */
  jsonVersion?: '1.0' | '1.1';
  /** Optional region override (defaults to the connection's region). */
  region?: string;
  /** Display name for clean error messages. */
  provider: string;
  action: string;
}

/** Sign and send an AWS JSON request; returns the parsed JSON response. */
export async function awsJson(req: AwsJsonRequest): Promise<unknown> {
  const creds = awsCreds(req.connection);
  const overrideRegion = req.region?.trim();
  const region = overrideRegion && overrideRegion.length > 0 ? overrideRegion : creds.region;
  const host = `${req.service}.${region}.amazonaws.com`;
  const body = JSON.stringify(req.payload);
  const target = req.target;
  const contentType = `application/x-amz-json-${req.jsonVersion ?? '1.1'}`;
  // These headers are part of the signature AND sent on the request verbatim.
  const signedHeaders = {
    'content-type': contentType,
    'x-amz-target': target,
  };
  const auth = signRequest({
    method: 'POST',
    host,
    path: '/',
    query: '',
    body,
    region,
    service: req.service,
    credentials: {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      ...(creds.sessionToken ? { sessionToken: creds.sessionToken } : {}),
    },
    headers: signedHeaders,
  });
  const res = await req.fetch(`https://${host}/`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      'X-Amz-Target': target,
      ...auth,
    },
    body,
  });
  await assertOk(res, { provider: req.provider, action: req.action, hint: awsHint });
  return await res.json();
}

export interface AwsRestRequest {
  fetch: SafeFetch;
  connection: unknown;
  /** SigV4 service scope, e.g. 'lambda'. Also the host prefix unless `host` is set. */
  service: string;
  /** Optional region override (defaults to the connection's region). */
  region?: string;
  /** Override the host (default `{service}.{region}.amazonaws.com`). */
  host?: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Request path, e.g. /2015-03-31/functions/foo/invocations. */
  path: string;
  /** Canonical (sorted, encoded) query string. */
  query?: string;
  /** Raw request body (already serialized). */
  body?: string;
  contentType?: string;
  /** Extra headers to sign + send (lowercased keys). */
  extraHeaders?: Record<string, string>;
  provider: string;
  action: string;
}

export interface AwsRestResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
}

/**
 * Sign and send an AWS REST request (JSON body posted to a path, not the
 * target-dispatch protocol). Used by Lambda Invoke. Throws on a non-2xx infra
 * error (via assertOk); returns the raw response so the caller can inspect
 * protocol headers (e.g. Lambda's `X-Amz-Function-Error`, which rides a 200).
 */
export async function awsRest(req: AwsRestRequest): Promise<AwsRestResponse> {
  const creds = awsCreds(req.connection);
  const overrideRegion = req.region?.trim();
  const region = overrideRegion && overrideRegion.length > 0 ? overrideRegion : creds.region;
  const host = req.host ?? `${req.service}.${region}.amazonaws.com`;
  const body = req.body ?? '';
  const signedHeaders: Record<string, string> = { ...(req.extraHeaders ?? {}) };
  if (req.contentType) signedHeaders['content-type'] = req.contentType;
  const auth = signRequest({
    method: req.method,
    host,
    path: req.path,
    query: req.query ?? '',
    body,
    region,
    service: req.service,
    credentials: {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      ...(creds.sessionToken ? { sessionToken: creds.sessionToken } : {}),
    },
    headers: signedHeaders,
  });
  const sendHeaders: Record<string, string> = { ...(req.extraHeaders ?? {}), ...auth };
  if (req.contentType) sendHeaders['Content-Type'] = req.contentType;
  const url = `https://${host}${req.path}${req.query ? `?${req.query}` : ''}`;
  const res = await req.fetch(url, {
    method: req.method,
    headers: sendHeaders,
    ...(body ? { body } : {}),
  });
  await assertOk(res, { provider: req.provider, action: req.action, hint: awsHint });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

export { extractApiErrorMessage };
