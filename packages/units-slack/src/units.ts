/**
 * Slack actions.
 *
 * Two transports:
 *   - `send_webhook` posts a raw text/Block Kit JSON payload to an Incoming
 *     Webhook URL (auth scheme `webhookUrl`). No scopes, no channel control.
 *   - everything else uses the Web API with a bot token (auth scheme `botToken`):
 *     channel messages, DMs, edits and reactions, with full Block Kit support.
 *
 * Block Kit reference: https://docs.slack.dev/block-kit
 * Build/preview blocks at https://app.slack.com/block-kit-builder
 */
import { z } from 'zod';
import { assertOk, defineUnit, requireConnectionField } from '@ncb/sdk';
import { loadChannels, loadUsers, messagePayload, slackApi } from './slack.js';

/** Block Kit blocks — a bare array, or a full { blocks: [...] } payload. */
const blocksField = z
  .union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())])
  .optional()
  .meta({
    title: 'Blocks (Block Kit JSON)',
    description:
      'Optional Block Kit blocks for rich formatting. Build it at ' +
      'https://app.slack.com/block-kit-builder and paste just the "blocks" array ' +
      '(the [ … ] part); a full { "blocks": [ … ] } payload is also accepted. ' +
      'When set, "Text" is used only as the notification fallback.',
  });

const textField = z
  .string()
  .optional()
  .meta({
    title: 'Text',
    description:
      'Message text. Supports Slack mrkdwn (*bold*, _italic_, <url|label>). ' +
      'Used as the notification fallback when Blocks are provided.',
  });

// ─── Incoming webhook ─────────────────────────────────────────────────────────

export const sendWebhook = defineUnit({
  key: 'send_webhook',
  displayName: 'Send Webhook Message',
  description:
    'Post a message to a Slack Incoming Webhook URL using raw text or a Block Kit ' +
    'JSON payload. The channel, username and icon are fixed by the webhook.',
  category: 'communication',
  version: 1,
  auth: { type: 'webhookUrl', required: true },
  inputs: z.object({
    text: textField,
    blocks: blocksField,
  }),
  outputs: z.object({ ok: z.boolean() }),
  run: async (ctx) => {
    const url = requireConnectionField(ctx.connection, 'webhookUrl', 'Slack webhook URL');
    const payload = messagePayload(ctx.inputs);
    if (payload.text === undefined && payload.blocks === undefined) {
      throw new Error('Provide a text message or Block Kit blocks to send.');
    }
    const res = await ctx.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    // Incoming webhooks reply with plain text "ok" (HTTP 200) on success, and a
    // non-2xx + reason (e.g. "invalid_payload", "channel_not_found") on failure.
    await assertOk(res, { provider: 'Slack', action: 'send webhook message' });
    return { ok: true };
  },
});

// ─── Web API (bot token) ───────────────────────────────────────────────────────

const postOutput = z.object({
  ok: z.boolean(),
  channel: z.string(),
  ts: z.string(),
});

export const postMessage = defineUnit({
  key: 'post_message',
  displayName: 'Send Channel Message',
  description: 'Post a message to a Slack channel using the Web API (chat.postMessage).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z.string().meta({
      title: 'Channel',
      description: 'The channel to post to.',
    }),
    text: textField,
    blocks: blocksField,
    thread_ts: z.string().optional().meta({
      title: 'Thread timestamp',
      description: 'Optional: reply in a thread by providing the parent message ts.',
    }),
    reply_broadcast: z.boolean().optional().meta({
      title: 'Also send to channel',
      description: 'When replying in a thread, also make the reply visible in the channel.',
    }),
    unfurl_links: z.boolean().optional().meta({
      title: 'Unfurl links',
      description: 'Show rich previews for links in the message.',
    }),
    unfurl_media: z.boolean().optional().meta({
      title: 'Unfurl media',
      description: 'Show rich previews for media (images, video) links in the message.',
    }),
  }),
  outputs: postOutput,
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const payload = messagePayload(ctx.inputs);
    if (payload.text === undefined && payload.blocks === undefined) {
      throw new Error('Provide a text message or Block Kit blocks to send.');
    }
    const res = await slackApi<{ ok: boolean; channel: string; ts: string }>(
      ctx,
      'chat.postMessage',
      {
        channel: ctx.inputs.channel,
        ...payload,
        ...(ctx.inputs.thread_ts ? { thread_ts: ctx.inputs.thread_ts } : {}),
        ...(ctx.inputs.reply_broadcast ? { reply_broadcast: true } : {}),
        ...(ctx.inputs.unfurl_links !== undefined ? { unfurl_links: ctx.inputs.unfurl_links } : {}),
        ...(ctx.inputs.unfurl_media !== undefined ? { unfurl_media: ctx.inputs.unfurl_media } : {}),
      },
    );
    return { ok: res.ok, channel: res.channel, ts: res.ts };
  },
});

export const sendDm = defineUnit({
  key: 'send_dm',
  displayName: 'Send Direct Message',
  description:
    'Open (or resume) a DM with a user and post a message (conversations.open + chat.postMessage).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    user: z.string().meta({ title: 'User', description: 'The user to direct-message.' }),
    text: textField,
    blocks: blocksField,
  }),
  outputs: postOutput,
  loadOptions: { user: loadUsers },
  run: async (ctx) => {
    const payload = messagePayload(ctx.inputs);
    if (payload.text === undefined && payload.blocks === undefined) {
      throw new Error('Provide a text message or Block Kit blocks to send.');
    }
    const opened = await slackApi<{ ok: boolean; channel?: { id?: string } }>(
      ctx,
      'conversations.open',
      // `return_im: true` guarantees a full `channel` object in the response.
      { users: ctx.inputs.user, return_im: true },
    );
    const channelId = opened.channel?.id;
    if (!channelId) {
      throw new Error('Slack did not return a DM channel for that user.');
    }
    const res = await slackApi<{ ok: boolean; channel: string; ts: string }>(
      ctx,
      'chat.postMessage',
      { channel: channelId, ...payload },
    );
    return { ok: res.ok, channel: res.channel, ts: res.ts };
  },
});

export const updateMessage = defineUnit({
  key: 'update_message',
  displayName: 'Update Message',
  description: 'Edit a message previously posted by this app (chat.update).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'Channel containing the message.' }),
    ts: z
      .string()
      .meta({ title: 'Message timestamp', description: 'The ts of the message to edit.' }),
    text: textField,
    blocks: blocksField,
  }),
  outputs: postOutput,
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const payload = messagePayload(ctx.inputs);
    if (payload.text === undefined && payload.blocks === undefined) {
      throw new Error('Provide a text message or Block Kit blocks to set.');
    }
    const res = await slackApi<{ ok: boolean; channel: string; ts: string }>(ctx, 'chat.update', {
      channel: ctx.inputs.channel,
      ts: ctx.inputs.ts,
      ...payload,
    });
    return { ok: res.ok, channel: res.channel, ts: res.ts };
  },
});

export const addReaction = defineUnit({
  key: 'add_reaction',
  displayName: 'Add Reaction',
  description: 'Add an emoji reaction to a message (reactions.add).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'Channel containing the message.' }),
    timestamp: z
      .string()
      .meta({ title: 'Message timestamp', description: 'The ts of the target message.' }),
    name: z
      .string()
      .meta({ title: 'Emoji name', description: 'Emoji name without colons, e.g. "thumbsup".' }),
  }),
  outputs: z.object({ ok: z.boolean() }),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApi<{ ok: boolean }>(ctx, 'reactions.add', {
      channel: ctx.inputs.channel,
      timestamp: ctx.inputs.timestamp,
      // Trim only wrapping colons; an emoji like `thumbsup::skin-tone-2` keeps
      // its significant internal `::`.
      name: ctx.inputs.name.replace(/^:+|:+$/g, ''),
    });
    return { ok: res.ok };
  },
});

export const slackUnits = [sendWebhook, postMessage, sendDm, updateMessage, addReaction] as const;
