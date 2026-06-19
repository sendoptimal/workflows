/**
 * Slack polling triggers.
 *
 * Why polling (not the Events API): Slack's Events API delivers every workspace's
 * events to ONE app-level Request URL configured in the app settings — it does
 * not fit the platform's per-trigger `/hooks/<publicId>` ingress (one endpoint
 * per flow+event). Polling the Web API reuses the existing poller, needs no
 * app-level URL, and works with the same bot-token connection the actions use.
 *
 * Cursor convention (same as the Jira/Pipedrive packs): the cursor is a string
 * watermark. The first poll baselines it and emits nothing (so connecting a flow
 * doesn't replay history); later polls emit only items past the watermark,
 * oldest-first, and advance it. `dedupeKey` collapses boundary redeliveries.
 *
 * Method args/scopes verified against https://docs.slack.dev/reference/methods.
 */
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult, TriggerSampleContext } from '@ncb/sdk';
import { loadChannels, slackApiGet } from './slack.js';

interface SlackResp {
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

interface HistoryResp extends SlackResp {
  messages?: Record<string, unknown>[];
}

interface ListResp extends SlackResp {
  channels?: { id: string; name?: string; created?: number }[];
}

/** Numeric value of a Slack message `ts` ("epoch.micro"); non-parseable → 0. */
function tsNum(ts: unknown): number {
  return typeof ts === 'string' ? Number(ts) || 0 : 0;
}

/** Safe string coercion for dedupe keys — only stringifies scalars. */
function str(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

// ─── New Message Posted to Channel ───────────────────────────────────────────

/**
 * Fires for each new message in the selected channel (public or private). The
 * bot must be a member of the channel for `conversations.history` to read it.
 * Watermark is the latest message `ts`; `oldest` is exclusive so we only pull
 * messages newer than the cursor.
 */
export const newMessageInChannel = defineTrigger<z.ZodUnknown, unknown>({
  key: 'new_message_in_channel',
  displayName: 'New Message Posted to Channel',
  description:
    'Fires when a new message is posted to the selected channel. The bot must be a member of the channel.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: z.unknown(),
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'The channel to watch.' }),
  }),
  loadOptions: { channel: loadChannels },
  dedupeKey: (m) => {
    const msg = m as { channel?: unknown; ts?: unknown };
    return `${str(msg.channel)}:${str(msg.ts)}`;
  },
  poll: async (ctx: PollContext<unknown>): Promise<PollResult<unknown>> => {
    const channel = typeof ctx.nodeInputs.channel === 'string' ? ctx.nodeInputs.channel : '';
    if (!channel) return { items: [], nextCursor: ctx.cursor };

    // First poll: baseline on the newest message, emit nothing.
    if (ctx.cursor === null) {
      const latest = await slackApiGet<HistoryResp>(ctx, 'conversations.history', {
        channel,
        limit: '1',
      });
      const ts = latest.messages?.[0]?.ts;
      return { items: [], nextCursor: typeof ts === 'string' ? ts : '0' };
    }

    const body = await slackApiGet<HistoryResp>(ctx, 'conversations.history', {
      channel,
      oldest: ctx.cursor,
      limit: '100',
    });
    const cur = Number(ctx.cursor) || 0;
    const fresh = (body.messages ?? [])
      .filter((m) => tsNum(m.ts) > cur)
      .sort((a, b) => tsNum(a.ts) - tsNum(b.ts)); // history is newest-first → flip
    const maxTs = fresh.reduce((mx, m) => Math.max(mx, tsNum(m.ts)), cur);
    return { items: fresh.map((m) => ({ ...m, channel })), nextCursor: String(maxTs) };
  },
  fetchSamples: async (ctx: TriggerSampleContext<unknown>): Promise<unknown[]> => {
    const channel = typeof ctx.nodeInputs.channel === 'string' ? ctx.nodeInputs.channel : '';
    if (!channel) return [];
    const body = await slackApiGet<HistoryResp>(ctx, 'conversations.history', {
      channel,
      limit: '3',
    });
    return (body.messages ?? []).slice(0, 3).map((m) => ({ ...m, channel }));
  },
});

// ─── New Channel ─────────────────────────────────────────────────────────────

/** Fires when a new public channel is created. Watermark on the `created` time. */
export const newChannel = defineTrigger<z.ZodUnknown, unknown>({
  key: 'new_channel',
  displayName: 'New Channel',
  description: 'Fires when a new public channel is created in the workspace.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: z.unknown(),
  dedupeKey: (c) => str((c as { id?: unknown }).id),
  poll: async (ctx: PollContext<unknown>): Promise<PollResult<unknown>> => {
    const body = await slackApiGet<ListResp>(ctx, 'conversations.list', {
      types: 'public_channel',
      exclude_archived: 'true',
      limit: '200',
    });
    const channels = body.channels ?? [];
    const maxCreated = channels.reduce((m, c) => Math.max(m, c.created ?? 0), 0);
    if (ctx.cursor === null) return { items: [], nextCursor: String(maxCreated) };
    const cur = Number(ctx.cursor) || 0;
    const fresh = channels
      .filter((c) => (c.created ?? 0) > cur)
      .sort((a, b) => (a.created ?? 0) - (b.created ?? 0));
    return { items: fresh, nextCursor: String(Math.max(cur, maxCreated)) };
  },
  fetchSamples: async (ctx: TriggerSampleContext<unknown>): Promise<unknown[]> => {
    const body = await slackApiGet<ListResp>(ctx, 'conversations.list', {
      types: 'public_channel',
      exclude_archived: 'true',
      limit: '5',
    });
    return (body.channels ?? []).slice(0, 3);
  },
});

export const slackTriggers = [newMessageInChannel, newChannel] as const;
