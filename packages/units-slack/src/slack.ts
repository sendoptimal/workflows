/**
 * Shared Slack Web API helpers.
 *
 * The single most important gotcha: Slack's Web API returns **HTTP 200 even on
 * failure**, signalling the real outcome with `{ "ok": false, "error": "…" }`
 * in the JSON body (https://docs.slack.dev/apis/web-api#evaluating_responses).
 * `assertOk` only catches transport/HTTP errors, so every call must ALSO check
 * the `ok` field and throw the provider's `error` string — otherwise a failed
 * post (e.g. `channel_not_found`) silently looks like a success.
 */
import { assertOk, requireConnectionField } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem, SafeFetch } from '@ncb/sdk';

const API = 'https://slack.com/api';

/** First trimmed, non-empty string from the candidates, else undefined. */
function firstNonEmpty(...vals: (string | undefined)[]): string | undefined {
  for (const v of vals) {
    const t = v?.trim();
    if (t) return t;
  }
  return undefined;
}

/** Slack returns next_cursor as "" (not absent) when there are no more pages. */
function nextCursor(meta?: { next_cursor?: string }): string | undefined {
  const c = meta?.next_cursor;
  return c && c.length > 0 ? c : undefined;
}

interface SlackResponse {
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

interface SlackCtx {
  connection: unknown;
  fetch: SafeFetch;
}

/** POST a JSON body to a Web API method using the connection's bot token. */
export async function slackApi<T extends SlackResponse>(
  ctx: SlackCtx,
  method: string,
  body: Record<string, unknown>,
): Promise<T> {
  const token = requireConnectionField(ctx.connection, 'botToken', 'Slack bot token');
  const res = await ctx.fetch(`${API}/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  });
  await assertOk(res, { provider: 'Slack', action: method });
  const json = await res.json<T>();
  if (!json.ok) {
    throw new Error(`Slack ${method} failed: ${json.error ?? 'unknown_error'}`);
  }
  return json;
}

/**
 * GET a Web API method (query params) using the connection's bot token. Works
 * from any context that carries a connection + fetch — loadOptions, polling
 * triggers and unit `run` all qualify.
 */
export async function slackApiGet<T extends SlackResponse>(
  ctx: SlackCtx,
  method: string,
  params: Record<string, string>,
): Promise<T> {
  const token = requireConnectionField(ctx.connection, 'botToken', 'Slack bot token');
  const qs = new URLSearchParams(params).toString();
  const res = await ctx.fetch(`${API}/${method}?${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  await assertOk(res, { provider: 'Slack', action: method });
  const json = await res.json<T>();
  if (!json.ok) {
    throw new Error(`Slack ${method} failed: ${json.error ?? 'unknown_error'}`);
  }
  return json;
}

/** Slack returns next_cursor as "" (not absent) when there are no more pages. */
export { nextCursor };

/**
 * Build the message payload shared by every "send" unit. When `blocks` are
 * present they drive the layout and `text` becomes the notification fallback
 * (https://docs.slack.dev/reference/methods/chat.postMessage#arguments).
 */
export function messagePayload(input: { text?: string; blocks?: unknown }): {
  text?: string;
  blocks?: unknown[];
} {
  const blocks = normalizeBlocks(input.blocks);
  if (blocks) return { blocks, text: input.text ?? ' ' };
  if (input.text) return { text: input.text };
  return {};
}

/**
 * Accept either a bare blocks array `[ … ]` or a full payload `{ "blocks": [ … ] }`
 * (what Block Kit Builder exports), so a common mis-paste still works.
 */
function normalizeBlocks(blocks: unknown): unknown[] | undefined {
  if (Array.isArray(blocks)) return blocks.length > 0 ? blocks : undefined;
  if (blocks && typeof blocks === 'object') {
    const inner = (blocks as { blocks?: unknown }).blocks;
    if (Array.isArray(inner)) return inner.length > 0 ? inner : undefined;
  }
  return undefined;
}

interface ConversationsList extends SlackResponse {
  channels?: { id: string; name: string; is_archived?: boolean }[];
  response_metadata?: { next_cursor?: string };
}

/** Channel picker — public + private channels, cursor-paginated (limit ≤ 200). */
export async function loadChannels(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const out: OptionItem[] = [];
  let cursor: string | undefined;
  // Cap total pages so a giant workspace can't spin forever in the builder.
  for (let page = 0; page < 20; page++) {
    const params: Record<string, string> = {
      types: 'public_channel,private_channel',
      exclude_archived: 'true',
      limit: '200',
    };
    if (cursor) params.cursor = cursor;
    const body = await slackApiGet<ConversationsList>(ctx, 'conversations.list', params);
    for (const c of body.channels ?? []) {
      out.push({ label: `#${c.name}`, value: c.id });
    }
    cursor = nextCursor(body.response_metadata);
    if (!cursor) break;
  }
  return out;
}

interface UsersList extends SlackResponse {
  members?: {
    id: string;
    name: string;
    deleted?: boolean;
    is_bot?: boolean;
    real_name?: string;
    profile?: { real_name?: string; display_name?: string };
  }[];
  response_metadata?: { next_cursor?: string };
}

/** User picker — real (non-bot, non-deleted) members, cursor-paginated. */
export async function loadUsers(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const out: OptionItem[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const params: Record<string, string> = { limit: '200' };
    if (cursor) params.cursor = cursor;
    const body = await slackApiGet<UsersList>(ctx, 'users.list', params);
    for (const m of body.members ?? []) {
      if (m.deleted || m.is_bot || m.id === 'USLACKBOT') continue;
      const label =
        firstNonEmpty(m.profile?.display_name, m.profile?.real_name, m.real_name) ?? m.name;
      out.push({ label, value: m.id });
    }
    cursor = nextCursor(body.response_metadata);
    if (!cursor) break;
  }
  return out;
}
