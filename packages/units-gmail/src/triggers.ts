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
  type GmailMessage,
  type ParsedMessage,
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
