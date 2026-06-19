import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';
import {
  GMAIL,
  USER,
  gmailFetch,
  loadLabels,
  parseMessage,
  parsedMessageSchema,
  matchesFrom,
  pollMessages,
  collectAttachments,
  attachmentItemSchema,
  type GmailMessage,
  type ParsedMessage,
  type AttachmentItem,
} from './gmail.js';

interface GmailConnection {
  accessToken: string;
}

const ICON = 'https://www.gstatic.com/images/branding/product/1x/gmail_2020q4_48dp.png';

interface NewEmailInputs {
  labelId?: string;
  query?: string;
  fromPattern?: string;
}

/** Fetch + parse a single message by id (format=full). */
async function getParsed(ctx: PollContext<GmailConnection>, id: string): Promise<ParsedMessage> {
  const res = await gmailFetch(
    ctx,
    `${GMAIL}/users/${USER}/messages/${encodeURIComponent(id)}?format=full`,
  );
  const full = await res.json<GmailMessage>();
  return parseMessage(full);
}

export const newEmail = defineTrigger<typeof parsedMessageSchema, GmailConnection>({
  key: 'new_email',
  displayName: 'New Email',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: parsedMessageSchema,
  inputs: z.object({
    labelId: z.string().optional().meta({
      title: 'Label',
      description: 'Only emails with this label (default: INBOX)',
    }),
    query: z.string().optional().meta({
      title: 'Search query',
      description: 'Gmail search, e.g. from:boss@acme.com subject:invoice',
    }),
    fromPattern: z.string().optional().meta({
      title: 'From matches',
      description:
        'Optional: only emails whose From header contains/matches this (substring or /regex/)',
    }),
  }),
  loadOptions: { labelId: loadLabels },
  dedupeKey: (m) => m.id ?? JSON.stringify(m),
  poll: async (ctx: PollContext<GmailConnection>): Promise<PollResult<ParsedMessage>> => {
    const { labelId, query, fromPattern } = (ctx.nodeInputs ?? {}) as NewEmailInputs;
    const label = labelId && labelId.length > 0 ? labelId : 'INBOX';
    const q = query && query.length > 0 ? query : undefined;

    // ── First run: bootstrap historyId without firing (avoids flooding on connect). ──
    if (!ctx.cursor) {
      const listParams = new URLSearchParams({ maxResults: '1', labelIds: label });
      if (q) listParams.set('q', q);
      const listRes = await gmailFetch(
        ctx,
        `${GMAIL}/users/${USER}/messages?${listParams.toString()}`,
      );
      const listBody = await listRes.json<{ messages?: { id: string }[] }>();
      const firstId = listBody.messages?.[0]?.id;
      if (!firstId) return { items: [], nextCursor: null };
      const metaRes = await gmailFetch(
        ctx,
        `${GMAIL}/users/${USER}/messages/${encodeURIComponent(firstId)}?format=metadata`,
      );
      const meta = await metaRes.json<{ historyId?: string }>();
      return { items: [], nextCursor: meta.historyId ?? null };
    }

    // ── Subsequent runs: walk the history list for added messages. ──
    const newIds: string[] = [];
    let latestHistoryId: string | null = ctx.cursor;
    let usedFallback = false;

    let pageToken: string | undefined;
    try {
      do {
        const hp = new URLSearchParams({
          startHistoryId: ctx.cursor,
          historyTypes: 'messageAdded',
          labelId: label,
        });
        if (pageToken) hp.set('pageToken', pageToken);
        const hres = await gmailFetch(ctx, `${GMAIL}/users/${USER}/history?${hp.toString()}`);
        const hbody = await hres.json<{
          history?: { id?: string; messagesAdded?: { message: { id: string } }[] }[];
          historyId?: string;
          nextPageToken?: string;
        }>();
        for (const h of hbody.history ?? []) {
          for (const ma of h.messagesAdded ?? []) {
            if (ma.message?.id) newIds.push(ma.message.id);
          }
          if (h.id) latestHistoryId = h.id;
        }
        if (hbody.historyId) latestHistoryId = hbody.historyId;
        pageToken = hbody.nextPageToken;
      } while (pageToken);
    } catch (err) {
      // 404 = the startHistoryId expired (Gmail prunes history). Fall back to
      // messages.list with the label/query; the platform's dedupe layer drops
      // already-seen ids, so emitting recent messages is safe. We also re-bootstrap
      // the historyId from the newest message so the next poll resumes via history.
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('404')) throw err;
      usedFallback = true;
      const fp = new URLSearchParams({ maxResults: '25', labelIds: label });
      if (q) fp.set('q', q);
      const fres = await gmailFetch(ctx, `${GMAIL}/users/${USER}/messages?${fp.toString()}`);
      const fbody = await fres.json<{ messages?: { id: string }[] }>();
      // messages.list returns newest-first; reverse to emit oldest-first.
      for (const m of (fbody.messages ?? []).slice().reverse()) newIds.push(m.id);
    }

    // Dedupe ids within this poll, preserving order.
    const seen = new Set<string>();
    const uniqueIds = newIds.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));

    // Fetch + parse each new message.
    const items: ParsedMessage[] = [];
    for (const id of uniqueIds) {
      const parsed = await getParsed(ctx, id);
      // History path is server-filtered by label only — apply `query` as a post-filter
      // there is impractical (no q on history API), so we accept label scoping plus the
      // optional fromPattern below. The fallback path already applied q server-side.
      if (fromPattern && fromPattern.length > 0 && !matchesFrom(parsed.from, fromPattern)) continue;
      items.push(parsed);
    }

    // If we fell back, re-anchor the cursor to the newest message's historyId so the
    // next poll uses history again instead of repeatedly listing.
    if (usedFallback && items.length > 0) {
      const newest = items[items.length - 1]!;
      if (newest.id) {
        const metaRes = await gmailFetch(
          ctx,
          `${GMAIL}/users/${USER}/messages/${encodeURIComponent(newest.id)}?format=metadata`,
        );
        const meta = await metaRes.json<{ historyId?: string }>();
        if (meta.historyId) latestHistoryId = meta.historyId;
      }
    }

    return { items, nextCursor: latestHistoryId ?? ctx.cursor };
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// MESSAGE-LIST TRIGGERS (q / labelIds variants over the shared internalDate poll)
// ═══════════════════════════════════════════════════════════════════════════════

export const newEmailMatchingSearch = defineTrigger<typeof parsedMessageSchema, GmailConnection>({
  key: 'new_email_matching_search',
  displayName: 'New Email Matching Search',
  description: 'Fires when a new email matches a Gmail search query.',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: parsedMessageSchema,
  inputs: z.object({
    query: z.string().meta({
      title: 'Search query',
      description: 'Gmail search, e.g. from:boss@acme.com subject:invoice has:attachment',
    }),
  }),
  dedupeKey: (m) => m.id ?? JSON.stringify(m),
  poll: (ctx: PollContext<GmailConnection>): Promise<PollResult<ParsedMessage>> => {
    const { query } = (ctx.nodeInputs ?? {}) as { query?: string };
    return pollMessages(ctx, { q: query });
  },
});

/**
 * History-based poll for "a label was added to a message" — including a label or
 * star applied to OLD mail, which an `internalDate` (receipt-time) watermark would
 * miss. Mirrors `newEmail`'s history walk, but on `labelAdded` events scoped to
 * `label`. First run anchors to the mailbox's current `historyId` and emits
 * nothing; on a pruned (404) historyId it falls back to a recent messages.list
 * (the platform dedupe drops already-seen ids) and re-anchors.
 */
async function pollLabelAdded(
  ctx: PollContext<GmailConnection>,
  label: string,
): Promise<PollResult<ParsedMessage>> {
  const profileHistoryId = async (): Promise<string | null> => {
    const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/profile`);
    return (await res.json<{ historyId?: string }>()).historyId ?? null;
  };

  if (!ctx.cursor) return { items: [], nextCursor: await profileHistoryId() };

  const newIds: string[] = [];
  let latestHistoryId: string | null = ctx.cursor;
  let usedFallback = false;
  let pageToken: string | undefined;
  try {
    do {
      const hp = new URLSearchParams({
        startHistoryId: ctx.cursor,
        historyTypes: 'labelAdded',
        labelId: label,
      });
      if (pageToken) hp.set('pageToken', pageToken);
      const hres = await gmailFetch(ctx, `${GMAIL}/users/${USER}/history?${hp.toString()}`);
      const hbody = await hres.json<{
        history?: { id?: string; labelsAdded?: { message: { id: string } }[] }[];
        historyId?: string;
        nextPageToken?: string;
      }>();
      for (const h of hbody.history ?? []) {
        for (const la of h.labelsAdded ?? []) {
          if (la.message?.id) newIds.push(la.message.id);
        }
        if (h.id) latestHistoryId = h.id;
      }
      if (hbody.historyId) latestHistoryId = hbody.historyId;
      pageToken = hbody.nextPageToken;
    } while (pageToken);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('404')) throw err;
    usedFallback = true;
    const fres = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages?maxResults=25&labelIds=${encodeURIComponent(label)}`,
    );
    const fbody = await fres.json<{ messages?: { id: string }[] }>();
    for (const m of (fbody.messages ?? []).slice().reverse()) newIds.push(m.id);
  }

  const seen = new Set<string>();
  const uniqueIds = newIds.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
  const items: ParsedMessage[] = [];
  for (const id of uniqueIds) items.push(await getParsed(ctx, id));

  if (usedFallback) latestHistoryId = (await profileHistoryId()) ?? latestHistoryId;
  return { items, nextCursor: latestHistoryId ?? ctx.cursor };
}

export const newLabeledEmail = defineTrigger<typeof parsedMessageSchema, GmailConnection>({
  key: 'new_labeled_email',
  displayName: 'New Labeled Email',
  description: 'Fires when the chosen label is applied to an email (new or existing).',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: parsedMessageSchema,
  inputs: z.object({
    labelId: z.string().meta({ title: 'Label', description: 'Fires when this label is applied' }),
  }),
  loadOptions: { labelId: loadLabels },
  dedupeKey: (m) => m.id ?? JSON.stringify(m),
  poll: (ctx: PollContext<GmailConnection>): Promise<PollResult<ParsedMessage>> => {
    const { labelId } = (ctx.nodeInputs ?? {}) as { labelId?: string };
    if (!labelId || labelId.length === 0)
      return Promise.resolve({ items: [], nextCursor: ctx.cursor });
    return pollLabelAdded(ctx, labelId);
  },
});

export const newStarredEmail = defineTrigger<typeof parsedMessageSchema, GmailConnection>({
  key: 'new_starred_email',
  displayName: 'New Starred Email',
  description: 'Fires when an email is starred (new or existing).',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: parsedMessageSchema,
  inputs: z.object({}),
  dedupeKey: (m) => m.id ?? JSON.stringify(m),
  poll: (ctx: PollContext<GmailConnection>): Promise<PollResult<ParsedMessage>> =>
    pollLabelAdded(ctx, 'STARRED'),
});

export const newAttachment = defineTrigger<typeof attachmentItemSchema, GmailConnection>({
  key: 'new_attachment',
  displayName: 'New Attachment',
  description: 'Fires once per attachment on new emails that have attachments.',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: attachmentItemSchema,
  inputs: z.object({
    query: z.string().optional().meta({
      title: 'Search query',
      description: 'Optional extra Gmail search to narrow which emails are scanned',
    }),
    labelId: z
      .string()
      .optional()
      .meta({ title: 'Label', description: 'Optional: only emails with this label' }),
  }),
  loadOptions: { labelId: loadLabels },
  // One emission per (message, attachment); dedupe so re-polls don't refire.
  dedupeKey: (a) => `${a.messageId ?? ''}:${a.attachmentId}`,
  poll: async (ctx: PollContext<GmailConnection>): Promise<PollResult<AttachmentItem>> => {
    const { query, labelId } = (ctx.nodeInputs ?? {}) as { query?: string; labelId?: string };
    const q = query && query.length > 0 ? `has:attachment ${query}` : 'has:attachment';
    const labelIds = labelId && labelId.length > 0 ? [labelId] : [];

    const listUrl = (pageToken?: string): string => {
      const params = new URLSearchParams({ maxResults: '100', q });
      for (const id of labelIds) params.append('labelIds', id);
      if (pageToken) params.set('pageToken', pageToken);
      return `${GMAIL}/users/${USER}/messages?${params.toString()}`;
    };
    const hydrate = async (id: string) => {
      const res = await gmailFetch(
        ctx,
        `${GMAIL}/users/${USER}/messages/${encodeURIComponent(id)}?format=full`,
      );
      const full = await res.json<GmailMessage>();
      return { full, parsed: parseMessage(full) };
    };
    const stampOf = (internalDate: string | null) => Number(internalDate) || 0;

    // First poll: baseline to the newest matching message; emit nothing.
    if (ctx.cursor === null) {
      const newest = (
        await (await gmailFetch(ctx, listUrl())).json<{ messages?: { id: string }[] }>()
      ).messages?.[0]?.id;
      const maxStamp = newest ? stampOf((await hydrate(newest)).parsed.internalDate) : 0;
      return { items: [], nextCursor: String(maxStamp) };
    }

    // Paginate newest-first, hydrating until we cross the cursor (reverse-chron),
    // so a burst of >100 attachment-bearing messages isn't silently dropped.
    const cur = Number(ctx.cursor) || 0;
    interface Carrier {
      stamp: number;
      atts: AttachmentItem[];
    }
    const carriers: Carrier[] = [];
    let maxStamp = cur;
    let pageToken: string | undefined;
    let pages = 0;
    let crossedCursor = false;
    do {
      const list = await (
        await gmailFetch(ctx, listUrl(pageToken))
      ).json<{
        messages?: { id: string }[];
        nextPageToken?: string;
      }>();
      for (const m of list.messages ?? []) {
        const { full, parsed } = await hydrate(m.id);
        const stamp = stampOf(parsed.internalDate);
        if (stamp <= cur) {
          crossedCursor = true;
          break;
        }
        if (stamp > maxStamp) maxStamp = stamp;
        const refs = collectAttachments(full.payload);
        if (refs.length === 0) continue;
        carriers.push({
          stamp,
          atts: refs.map((r) => ({
            messageId: parsed.id,
            threadId: parsed.threadId,
            attachmentId: r.attachmentId,
            filename: r.filename,
            mimeType: r.mimeType,
            size: r.size,
            from: parsed.from,
            to: parsed.to,
            subject: parsed.subject,
            date: parsed.date,
            internalDate: parsed.internalDate,
          })),
        });
      }
      pageToken = list.nextPageToken;
      pages += 1;
    } while (pageToken && !crossedCursor && pages < 20);

    const items = carriers.sort((a, b) => a.stamp - b.stamp).flatMap((c) => c.atts);
    return { items, nextCursor: String(maxStamp) };
  },
});

// ─── New Label (labels.list, dedupe on label id) ────────────────────────────────

const labelItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string().nullable(),
});
type LabelItem = z.infer<typeof labelItemSchema>;

async function fetchLabels(ctx: PollContext<GmailConnection>): Promise<LabelItem[]> {
  const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/labels`);
  const body = await res.json<{ labels?: { id: string; name: string; type?: string }[] }>();
  return (body.labels ?? []).map((l) => ({ id: l.id, name: l.name, type: l.type ?? null }));
}

export const newLabel = defineTrigger<typeof labelItemSchema, GmailConnection>({
  key: 'new_label',
  displayName: 'New Label',
  description: 'Fires when a new label is created in the account.',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: labelItemSchema,
  inputs: z.object({}),
  dedupeKey: (l) => l.id,
  poll: async (ctx: PollContext<GmailConnection>): Promise<PollResult<LabelItem>> => {
    const labels = await fetchLabels(ctx);
    // Label ids are not monotonic; baseline the set on first poll, then emit any
    // id not present in the cursor's known set. Cursor = JSON array of seen ids.
    const allIds = labels.map((l) => l.id);
    if (ctx.cursor === null) {
      return { items: [], nextCursor: JSON.stringify(allIds) };
    }
    let known: string[] = [];
    try {
      const parsed: unknown = JSON.parse(ctx.cursor);
      if (Array.isArray(parsed)) known = parsed.filter((x): x is string => typeof x === 'string');
    } catch {
      known = [];
    }
    const knownSet = new Set(known);
    const items = labels.filter((l) => !knownSet.has(l.id));
    return { items, nextCursor: JSON.stringify(allIds) };
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// THREAD-LEVEL TRIGGERS (conversations)
// ═══════════════════════════════════════════════════════════════════════════════
//
// Gmail's threads.list carries no per-thread timestamp, so these run off the
// history API (event-based) like newEmail rather than a timestamp watermark: walk
// messageAdded / labelAdded records since the cursor historyId, collect affected
// threadIds, and resolve each via threads.get. "New Conversation" emits only a
// thread whose FIRST message is among the just-added messages (so replies to
// existing threads don't fire); "New Labeled Conversation" emits any thread that
// just received the chosen label. dedupe on threadId.

const threadSampleSchema = z
  .object({
    threadId: z.string(),
    messageId: z.string().nullable(),
    from: z.string().nullable(),
    to: z.string().nullable(),
    subject: z.string().nullable(),
    snippet: z.string(),
    date: z.string().nullable(),
    messageCount: z.number(),
  })
  .catchall(z.unknown());
type ThreadItem = z.infer<typeof threadSampleSchema>;

interface HistoryEvent {
  messageId: string;
  threadId: string;
}

/** Read the mailbox's current historyId (used to baseline / re-anchor the cursor). */
async function currentHistoryId(ctx: PollContext<GmailConnection>): Promise<string | null> {
  const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/profile`);
  return (await res.json<{ historyId?: string }>()).historyId ?? null;
}

/**
 * Walk the Gmail history list since `startHistoryId` for one history type and
 * return the affected (messageId, threadId) pairs plus the new historyId cursor.
 * On a pruned-history 404 it falls back to a recent messages.list (which also
 * carries threadId) and re-anchors the cursor from the mailbox profile.
 */
async function walkHistory(
  ctx: PollContext<GmailConnection>,
  startHistoryId: string,
  opts: { historyType: 'messageAdded' | 'labelAdded'; labelId?: string },
): Promise<{ events: HistoryEvent[]; nextCursor: string }> {
  const events: HistoryEvent[] = [];
  let latest = startHistoryId;
  let pageToken: string | undefined;
  try {
    do {
      const hp = new URLSearchParams({ startHistoryId, historyTypes: opts.historyType });
      if (opts.labelId) hp.set('labelId', opts.labelId);
      if (pageToken) hp.set('pageToken', pageToken);
      const hres = await gmailFetch(ctx, `${GMAIL}/users/${USER}/history?${hp.toString()}`);
      const hbody = await hres.json<{
        history?: {
          id?: string;
          messagesAdded?: { message: { id: string; threadId: string } }[];
          labelsAdded?: { message: { id: string; threadId: string } }[];
        }[];
        historyId?: string;
        nextPageToken?: string;
      }>();
      for (const h of hbody.history ?? []) {
        const recs = opts.historyType === 'messageAdded' ? h.messagesAdded : h.labelsAdded;
        for (const r of recs ?? []) {
          if (r.message?.id && r.message?.threadId) {
            events.push({ messageId: r.message.id, threadId: r.message.threadId });
          }
        }
        if (h.id) latest = h.id;
      }
      if (hbody.historyId) latest = hbody.historyId;
      pageToken = hbody.nextPageToken;
    } while (pageToken);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('404')) throw err;
    const fp = new URLSearchParams({ maxResults: '25' });
    if (opts.labelId) fp.append('labelIds', opts.labelId);
    const fres = await gmailFetch(ctx, `${GMAIL}/users/${USER}/messages?${fp.toString()}`);
    const fbody = await fres.json<{ messages?: { id: string; threadId: string }[] }>();
    for (const m of (fbody.messages ?? []).slice().reverse()) {
      if (m.id && m.threadId) events.push({ messageId: m.id, threadId: m.threadId });
    }
    latest = (await currentHistoryId(ctx)) ?? latest;
  }
  return { events, nextCursor: latest };
}

/** threads.get (metadata) → its messages, or null if the thread is gone (404). */
async function getThreadMessages(
  ctx: PollContext<GmailConnection>,
  threadId: string,
): Promise<GmailMessage[] | null> {
  const url =
    `${GMAIL}/users/${USER}/threads/${encodeURIComponent(threadId)}` +
    '?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date';
  try {
    const res = await gmailFetch(ctx, url);
    return (await res.json<{ messages?: GmailMessage[] }>()).messages ?? [];
  } catch {
    return null; // deleted/inaccessible between the history record and now
  }
}

/** Build a conversation item from a thread's first message + size. */
function buildThreadItem(threadId: string, messages: GmailMessage[]): ThreadItem | null {
  const first = messages[0];
  if (!first) return null;
  const p = parseMessage(first);
  return {
    threadId,
    messageId: p.id,
    from: p.from,
    to: p.to,
    subject: p.subject,
    snippet: first.snippet ?? p.snippet,
    date: p.date,
    messageCount: messages.length,
  };
}

export const newConversation = defineTrigger<typeof threadSampleSchema, GmailConnection>({
  key: 'new_conversation',
  displayName: 'New Conversation',
  description: 'Fires when a new email conversation (thread) is started.',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: threadSampleSchema,
  inputs: z.object({
    labelId: z.string().optional().meta({
      title: 'Label',
      description: 'Only conversations under this label (default: any)',
    }),
  }),
  loadOptions: { labelId: loadLabels },
  dedupeKey: (t) => t.threadId,
  poll: async (ctx: PollContext<GmailConnection>): Promise<PollResult<ThreadItem>> => {
    if (!ctx.cursor) return { items: [], nextCursor: await currentHistoryId(ctx) };
    const cursor = ctx.cursor;
    const { labelId } = (ctx.nodeInputs ?? {}) as { labelId?: string };
    const { events, nextCursor } = await walkHistory(ctx, cursor, {
      historyType: 'messageAdded',
      labelId: labelId && labelId.length > 0 ? labelId : undefined,
    });
    const newMsgIds = new Set(events.map((e) => e.messageId));
    const threadIds = [...new Set(events.map((e) => e.threadId))];
    const items: ThreadItem[] = [];
    for (const threadId of threadIds) {
      const messages = await getThreadMessages(ctx, threadId);
      if (!messages) continue;
      const first = messages[0];
      // New conversation only: the thread's FIRST message must be newly added
      // (otherwise this is a reply to a pre-existing thread).
      if (!first?.id || !newMsgIds.has(first.id)) continue;
      const item = buildThreadItem(threadId, messages);
      if (item) items.push(item);
    }
    return { items, nextCursor };
  },
});

export const newLabeledConversation = defineTrigger<typeof threadSampleSchema, GmailConnection>({
  key: 'new_labeled_conversation',
  displayName: 'New Labeled Conversation',
  description: 'Fires when a conversation (thread) receives the chosen label.',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: threadSampleSchema,
  inputs: z.object({
    labelId: z
      .string()
      .meta({ title: 'Label', description: 'Fires when this label is applied to a conversation' }),
  }),
  loadOptions: { labelId: loadLabels },
  dedupeKey: (t) => t.threadId,
  poll: async (ctx: PollContext<GmailConnection>): Promise<PollResult<ThreadItem>> => {
    const { labelId } = (ctx.nodeInputs ?? {}) as { labelId?: string };
    if (!labelId || labelId.length === 0) return { items: [], nextCursor: ctx.cursor };
    if (!ctx.cursor) return { items: [], nextCursor: await currentHistoryId(ctx) };
    const cursor = ctx.cursor;
    const { events, nextCursor } = await walkHistory(ctx, cursor, {
      historyType: 'labelAdded',
      labelId,
    });
    const threadIds = [...new Set(events.map((e) => e.threadId))];
    const items: ThreadItem[] = [];
    for (const threadId of threadIds) {
      const messages = await getThreadMessages(ctx, threadId);
      if (!messages) continue;
      const item = buildThreadItem(threadId, messages);
      if (item) items.push(item);
    }
    return { items, nextCursor };
  },
});

export const gmailTriggers = [
  newEmail,
  newEmailMatchingSearch,
  newLabeledEmail,
  newStarredEmail,
  newAttachment,
  newLabel,
  newConversation,
  newLabeledConversation,
] as const;
