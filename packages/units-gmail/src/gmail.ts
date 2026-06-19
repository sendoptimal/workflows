import { z } from 'zod';
import { getAccessToken } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem, SafeFetch, SafeFetchResponse } from '@ncb/sdk';

export const GMAIL = 'https://gmail.googleapis.com/gmail/v1';
export const USER = 'me';

// ─── Auth ─────────────────────────────────────────────────────────────────────

// Resolve the OAuth token via the SDK accessor so the field name / wrapper shape
// can never drift between the builder test path and live worker runs.
export function tok(ctx: { connection: unknown }): string {
  return getAccessToken(ctx.connection);
}

export function auth(ctx: { connection: unknown }): Record<string, string> {
  return { Authorization: `Bearer ${tok(ctx)}` };
}

export function jsonH(ctx: { connection: unknown }): Record<string, string> {
  return { ...auth(ctx), 'Content-Type': 'application/json' };
}

/**
 * Wraps a Gmail API call — sets the Authorization header and converts 401/403
 * into a clear reconnect message, mirroring units-google-sheets `sheetsApiFetch`.
 * Throws on any other non-2xx with the response body for debugging.
 */
export async function gmailFetch(
  ctx: { connection: unknown; fetch: SafeFetch },
  url: string,
  init?: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<SafeFetchResponse> {
  const headers = { ...auth(ctx), ...(init?.headers ?? {}) };
  let res: SafeFetchResponse;
  try {
    res = await ctx.fetch(url, { ...init, headers });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('401') || msg.includes('403') || msg.toLowerCase().includes('unauthorized')) {
      throw new Error('Gmail token expired or missing scope — reconnect your Google account.', {
        cause: err,
      });
    }
    throw err;
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('Gmail token expired or missing scope — reconnect your Google account.');
  }
  if (res.status < 200 || res.status >= 300) {
    const text = await res.text();
    throw new Error(`Gmail API error (${String(res.status)}): ${text.slice(0, 300)}`);
  }
  return res;
}

// ─── loadOptions: labels ────────────────────────────────────────────────────

/** Lists both system and user labels; shows the label name, sends the label id. */
export async function loadLabels(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/labels`);
  const body = await res.json<{ labels?: { id: string; name: string }[] }>();
  return (body.labels ?? []).map((l) => ({ label: l.name, value: l.id }));
}

// ─── base64url helpers ──────────────────────────────────────────────────────

export function base64UrlEncode(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function base64UrlDecode(data: string): string {
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

// ─── RFC 2822 message building ──────────────────────────────────────────────

export interface BuildRawInput {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  /** Extra raw headers (e.g. In-Reply-To, References) appended verbatim. */
  extraHeaders?: Record<string, string>;
}

/** Strip CR/LF from a header value so a crafted input can't inject extra headers. */
function sanitizeHeader(v: string): string {
  return v.replace(/[\r\n]+/g, ' ').trim();
}

/** RFC 2047 encoded-word for non-ASCII header text (e.g. a Unicode subject). */
function encodeHeaderWord(v: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(v)) return v; // pure ASCII — no encoding needed
  return `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;
}

/** Builds an RFC 2822 message and returns the base64url-encoded `raw` string. */
export function buildRaw(input: BuildRawInput): string {
  const { to, cc, bcc, subject, bodyText, bodyHtml, extraHeaders } = input;
  // Header VALUES are sanitized (CRLF-stripped) to prevent header injection via
  // a crafted recipient/subject; non-ASCII subjects are RFC 2047 encoded.
  const headers: string[] = [`To: ${sanitizeHeader(to)}`];
  if (cc) headers.push(`Cc: ${sanitizeHeader(cc)}`);
  if (bcc) headers.push(`Bcc: ${sanitizeHeader(bcc)}`);
  headers.push(`Subject: ${encodeHeaderWord(sanitizeHeader(subject))}`);
  headers.push('MIME-Version: 1.0');
  // Prefer HTML if supplied, otherwise plain text.
  const isHtml = typeof bodyHtml === 'string' && bodyHtml.length > 0;
  const body = isHtml ? bodyHtml : (bodyText ?? '');
  headers.push(`Content-Type: ${isHtml ? 'text/html' : 'text/plain'}; charset="UTF-8"`);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.push(`${sanitizeHeader(k)}: ${sanitizeHeader(v)}`);
    }
  }
  const message = `${headers.join('\r\n')}\r\n\r\n${body}`;
  return base64UrlEncode(message);
}

// ─── Output schemas (so the data picker can bind fields pre-run) ──────────────

export const parsedMessageSchema = z.object({
  id: z.string().nullable(),
  threadId: z.string().nullable(),
  labelIds: z.array(z.string()),
  snippet: z.string(),
  internalDate: z.string().nullable(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  cc: z.string().nullable(),
  subject: z.string().nullable(),
  date: z.string().nullable(),
  bodyText: z.string().nullable(),
  bodyHtml: z.string().nullable(),
});

export const sendResultSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).optional(),
});

// ─── Message parsing ────────────────────────────────────────────────────────

interface GmailHeader {
  name: string;
  value: string;
}
interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
}
export interface GmailMessage {
  id?: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

export interface ParsedMessage {
  id: string | null;
  threadId: string | null;
  labelIds: string[];
  snippet: string;
  internalDate: string | null;
  from: string | null;
  to: string | null;
  cc: string | null;
  subject: string | null;
  date: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
}

function findHeader(headers: GmailHeader[] | undefined, name: string): string | null {
  if (!headers) return null;
  const lower = name.toLowerCase();
  const h = headers.find((x) => x.name.toLowerCase() === lower);
  return h ? h.value : null;
}

/** Recursively walks payload + parts, collecting the first text/plain and text/html bodies. */
function walkParts(
  part: GmailPart | undefined,
  acc: { text: string | null; html: string | null },
): void {
  if (!part) return;
  const mime = (part.mimeType ?? '').toLowerCase();
  const data = part.body?.data;
  if (data) {
    if (mime === 'text/plain' && acc.text === null) acc.text = base64UrlDecode(data);
    else if (mime === 'text/html' && acc.html === null) acc.html = base64UrlDecode(data);
  }
  if (part.parts) for (const p of part.parts) walkParts(p, acc);
}

/** Parses a full Gmail message resource into a clean, flat object. */
export function parseMessage(full: GmailMessage): ParsedMessage {
  const headers = full.payload?.headers;
  const acc: { text: string | null; html: string | null } = { text: null, html: null };
  walkParts(full.payload, acc);
  return {
    id: full.id ?? null,
    threadId: full.threadId ?? null,
    labelIds: full.labelIds ?? [],
    snippet: full.snippet ?? '',
    internalDate: full.internalDate ?? null,
    from: findHeader(headers, 'From'),
    to: findHeader(headers, 'To'),
    cc: findHeader(headers, 'Cc'),
    subject: findHeader(headers, 'Subject'),
    date: findHeader(headers, 'Date'),
    bodyText: acc.text,
    bodyHtml: acc.html,
  };
}

// ─── Attachments ──────────────────────────────────────────────────────────────

export interface GmailAttachmentRef {
  filename: string;
  mimeType: string;
  size: number;
  attachmentId: string;
}

export const attachmentItemSchema = z.object({
  messageId: z.string().nullable(),
  threadId: z.string().nullable(),
  attachmentId: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  size: z.number(),
  // Basic message headers so the data picker can show context per attachment.
  from: z.string().nullable(),
  to: z.string().nullable(),
  subject: z.string().nullable(),
  date: z.string().nullable(),
  internalDate: z.string().nullable(),
});
export type AttachmentItem = z.infer<typeof attachmentItemSchema>;

/** Recursively collect every attachment part (has a filename + an attachmentId). */
export function collectAttachments(part: GmailPart | undefined): GmailAttachmentRef[] {
  const out: GmailAttachmentRef[] = [];
  const walk = (p: GmailPart | undefined): void => {
    if (!p) return;
    const filename = p.filename ?? '';
    const attachmentId = p.body?.attachmentId;
    if (filename.length > 0 && attachmentId) {
      out.push({
        filename,
        mimeType: p.mimeType ?? 'application/octet-stream',
        size: p.body?.size ?? 0,
        attachmentId,
      });
    }
    if (p.parts) for (const c of p.parts) walk(c);
  };
  walk(part);
  return out;
}

// ─── Generic message-list poll ────────────────────────────────────────────────

/** Hydrate one message id to a ParsedMessage. */
async function fetchMessage(
  ctx: { connection: unknown; fetch: SafeFetch },
  id: string,
): Promise<ParsedMessage> {
  const res = await gmailFetch(
    ctx,
    `${GMAIL}/users/${USER}/messages/${encodeURIComponent(id)}?format=full`,
  );
  return parseMessage(await res.json<GmailMessage>());
}

/** Build a `messages.list` URL with the search filters applied. */
function listUrl(opts: { q?: string; labelIds?: string[] }, pageToken?: string): string {
  const params = new URLSearchParams({ maxResults: '100' });
  if (opts.q && opts.q.length > 0) params.set('q', opts.q);
  for (const id of opts.labelIds ?? []) params.append('labelIds', id);
  if (pageToken) params.set('pageToken', pageToken);
  return `${GMAIL}/users/${USER}/messages?${params.toString()}`;
}

/** Hard cap on pages walked per poll, so a huge mailbox can't run unbounded. */
const MAX_POLL_PAGES = 20;

/**
 * Lists messages matching a Gmail search (`q` and/or `labelIds`) newest-first
 * and watermarks on `internalDate` (epoch ms as a string). First poll baselines
 * (emits nothing) off just the newest message; later polls PAGINATE — hydrating
 * messages until one is at/under the cursor (the list is reverse-chronological,
 * so everything after it is older) — then emit the new ones oldest-first. This
 * paging is what keeps a burst of >100 new messages between polls from being
 * silently dropped. Mirrors the Jira `ms`-watermark cursor shape.
 */
export async function pollMessages(
  ctx: { connection: unknown; fetch: SafeFetch; cursor: string | null },
  opts: { q?: string; labelIds?: string[] },
): Promise<{ items: ParsedMessage[]; nextCursor: string | null }> {
  const stamp = (m: ParsedMessage) => Number(m.internalDate) || 0;

  // First poll: baseline to the newest matching message without scanning the mailbox.
  if (ctx.cursor === null) {
    const listRes = await gmailFetch(ctx, listUrl(opts));
    const newest = (await listRes.json<{ messages?: { id: string }[] }>()).messages?.[0]?.id;
    const maxStamp = newest ? stamp(await fetchMessage(ctx, newest)) : 0;
    return { items: [], nextCursor: String(maxStamp) };
  }

  const cur = Number(ctx.cursor) || 0;
  const fresh: ParsedMessage[] = [];
  let maxStamp = cur;
  let pageToken: string | undefined;
  let pages = 0;
  let crossedCursor = false;
  do {
    const listRes = await gmailFetch(ctx, listUrl(opts, pageToken));
    const list = await listRes.json<{ messages?: { id: string }[]; nextPageToken?: string }>();
    for (const m of list.messages ?? []) {
      const parsed = await fetchMessage(ctx, m.id);
      const s = stamp(parsed);
      if (s > cur) {
        fresh.push(parsed);
        if (s > maxStamp) maxStamp = s;
      } else {
        crossedCursor = true; // reverse-chronological: nothing further is newer
        break;
      }
    }
    pageToken = list.nextPageToken;
    pages += 1;
  } while (pageToken && !crossedCursor && pages < MAX_POLL_PAGES);

  fresh.sort((a, b) => stamp(a) - stamp(b));
  return { items: fresh, nextCursor: String(maxStamp) };
}

/** Applies a `fromPattern` post-filter: `/regex/` → regex on From, else substring (case-insensitive). */
export function matchesFrom(from: string | null, pattern: string): boolean {
  const f = from ?? '';
  const re = /^\/(.*)\/([a-z]*)$/.exec(pattern);
  if (re) {
    try {
      return new RegExp(re[1]!, re[2]).test(f);
    } catch {
      return f.toLowerCase().includes(pattern.toLowerCase());
    }
  }
  return f.toLowerCase().includes(pattern.toLowerCase());
}
