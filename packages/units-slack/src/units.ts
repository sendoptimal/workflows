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
import { loadChannels, loadUsers, messagePayload, slackApi, slackApiGet } from './slack.js';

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

export const deleteMessage = defineUnit({
  key: 'delete_message',
  displayName: 'Delete Message',
  description: 'Delete a message previously posted by this app (chat.delete).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'Channel containing the message.' }),
    ts: z
      .string()
      .meta({ title: 'Message timestamp', description: 'The ts of the message to delete.' }),
  }),
  outputs: z.object({ ok: z.boolean(), channel: z.string(), ts: z.string() }),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApi<{ ok: boolean; channel: string; ts: string }>(ctx, 'chat.delete', {
      channel: ctx.inputs.channel,
      ts: ctx.inputs.ts,
    });
    return { ok: res.ok, channel: res.channel, ts: res.ts };
  },
});

export const scheduleMessage = defineUnit({
  key: 'schedule_message',
  displayName: 'Schedule Channel Message',
  description: 'Schedule a message to post to a channel at a future time (chat.scheduleMessage).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'The channel to post to.' }),
    post_at: z.number().int().positive().meta({
      title: 'Post at (Unix seconds)',
      description: 'When to post, as a Unix timestamp in seconds. Must be in the future.',
    }),
    text: textField,
    blocks: blocksField,
    thread_ts: z.string().optional().meta({
      title: 'Thread timestamp',
      description: 'Optional: schedule the message as a reply to this parent message ts.',
    }),
  }),
  outputs: z.object({
    ok: z.boolean(),
    channel: z.string(),
    scheduled_message_id: z.string(),
    post_at: z.union([z.string(), z.number()]),
  }),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const payload = messagePayload(ctx.inputs);
    if (payload.text === undefined && payload.blocks === undefined) {
      throw new Error('Provide a text message or Block Kit blocks to schedule.');
    }
    const res = await slackApi<{
      ok: boolean;
      channel: string;
      scheduled_message_id: string;
      post_at: string | number;
    }>(ctx, 'chat.scheduleMessage', {
      channel: ctx.inputs.channel,
      post_at: ctx.inputs.post_at,
      ...payload,
      ...(ctx.inputs.thread_ts ? { thread_ts: ctx.inputs.thread_ts } : {}),
    });
    return {
      ok: res.ok,
      channel: res.channel,
      scheduled_message_id: res.scheduled_message_id,
      post_at: res.post_at,
    };
  },
});

export const cancelScheduledMessage = defineUnit({
  key: 'cancel_scheduled_message',
  displayName: 'Cancel Scheduled Message',
  description: 'Cancel a message previously scheduled with Schedule Channel Message.',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z
      .string()
      .meta({ title: 'Channel', description: 'Channel the message was scheduled in.' }),
    scheduled_message_id: z.string().meta({
      title: 'Scheduled Message ID',
      description: 'The scheduled_message_id returned when the message was scheduled.',
    }),
  }),
  outputs: z.object({ ok: z.boolean() }),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApi<{ ok: boolean }>(ctx, 'chat.deleteScheduledMessage', {
      channel: ctx.inputs.channel,
      scheduled_message_id: ctx.inputs.scheduled_message_id,
    });
    return { ok: res.ok };
  },
});

export const createChannel = defineUnit({
  key: 'create_channel',
  displayName: 'Create Channel',
  description: 'Create a new public or private channel (conversations.create).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    name: z.string().min(1).meta({
      title: 'Channel Name',
      description: 'Lowercase, no spaces or periods, max 80 chars (e.g. project-alpha).',
    }),
    is_private: z.boolean().default(false).meta({
      title: 'Private',
      description: 'Create as a private channel.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await slackApi<{ ok: boolean; channel: unknown }>(ctx, 'conversations.create', {
      name: ctx.inputs.name,
      is_private: ctx.inputs.is_private,
    });
    return { ok: res.ok, channel: res.channel };
  },
});

export const inviteToChannel = defineUnit({
  key: 'invite_to_channel',
  displayName: 'Invite User to Channel',
  description: 'Invite one or more users to a channel (conversations.invite).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'The channel to invite users to.' }),
    users: z.string().meta({
      title: 'Users',
      description: 'Comma-separated user IDs to invite (up to 100).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { channel: loadChannels, users: loadUsers },
  run: async (ctx) => {
    const users = ctx.inputs.users
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean)
      .join(',');
    const res = await slackApi<{ ok: boolean; channel: unknown }>(ctx, 'conversations.invite', {
      channel: ctx.inputs.channel,
      users,
    });
    return { ok: res.ok, channel: res.channel };
  },
});

export const removeFromChannel = defineUnit({
  key: 'remove_from_channel',
  displayName: 'Remove User from Channel',
  description: 'Remove a user from a channel (conversations.kick).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z
      .string()
      .meta({ title: 'Channel', description: 'The channel to remove the user from.' }),
    user: z.string().meta({ title: 'User', description: 'The user to remove.' }),
  }),
  outputs: z.object({ ok: z.boolean() }),
  loadOptions: { channel: loadChannels, user: loadUsers },
  run: async (ctx) => {
    const res = await slackApi<{ ok: boolean }>(ctx, 'conversations.kick', {
      channel: ctx.inputs.channel,
      user: ctx.inputs.user,
    });
    return { ok: res.ok };
  },
});

export const archiveConversation = defineUnit({
  key: 'archive_conversation',
  displayName: 'Archive Channel',
  description: 'Archive a channel or conversation (conversations.archive).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'The channel to archive.' }),
  }),
  outputs: z.object({ ok: z.boolean() }),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApi<{ ok: boolean }>(ctx, 'conversations.archive', {
      channel: ctx.inputs.channel,
    });
    return { ok: res.ok };
  },
});

export const setChannelTopic = defineUnit({
  key: 'set_channel_topic',
  displayName: 'Set Channel Topic',
  description: 'Set the topic of a channel (conversations.setTopic).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'The channel to set the topic on.' }),
    topic: z
      .string()
      .meta({ title: 'Topic', description: 'The new channel topic (max 250 chars).' }),
  }),
  outputs: z.unknown(),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApi<{ ok: boolean; channel: unknown }>(ctx, 'conversations.setTopic', {
      channel: ctx.inputs.channel,
      topic: ctx.inputs.topic,
    });
    return { ok: res.ok, channel: res.channel };
  },
});

// ─── Searches & lookups (GET) ────────────────────────────────────────────────

export const findUserByEmail = defineUnit({
  key: 'find_user_by_email',
  displayName: 'Find User by Email',
  description: 'Look up a Slack user by email address (users.lookupByEmail).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    email: z
      .string()
      .email()
      .meta({ title: 'Email', description: 'The email address to look up.' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    // users.lookupByEmail returns ok:false + "users_not_found" when nothing
    // matches; surface that as a clean not-found result instead of throwing.
    try {
      const res = await slackApiGet<{ ok: boolean; user: unknown }>(ctx, 'users.lookupByEmail', {
        email: ctx.inputs.email,
      });
      return { found: true, user: res.user };
    } catch (err) {
      if (err instanceof Error && err.message.includes('users_not_found')) {
        return { found: false, user: null };
      }
      throw err;
    }
  },
});

export const getPermalink = defineUnit({
  key: 'get_permalink',
  displayName: 'Get Message Permalink',
  description: 'Get the permalink URL for a specific message (chat.getPermalink).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'Channel containing the message.' }),
    message_ts: z
      .string()
      .meta({ title: 'Message timestamp', description: 'The ts of the message.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApiGet<{ ok: boolean; permalink: string; channel: string }>(
      ctx,
      'chat.getPermalink',
      { channel: ctx.inputs.channel, message_ts: ctx.inputs.message_ts },
    );
    return { ok: res.ok, permalink: res.permalink, channel: res.channel };
  },
});

export const getConversation = defineUnit({
  key: 'get_conversation',
  displayName: 'Get Conversation',
  description: 'Retrieve information about a channel or conversation (conversations.info).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'The channel to look up.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApiGet<{ ok: boolean; channel: unknown }>(ctx, 'conversations.info', {
      channel: ctx.inputs.channel,
    });
    return { ok: res.ok, channel: res.channel };
  },
});

export const getThreadReplies = defineUnit({
  key: 'get_thread_replies',
  displayName: 'Retrieve Thread Messages',
  description: 'Retrieve all replies in a message thread (conversations.replies).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'Channel containing the thread.' }),
    ts: z
      .string()
      .meta({ title: 'Thread timestamp', description: 'The ts of the thread parent message.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApiGet<{ ok: boolean; messages: unknown[]; has_more?: boolean }>(
      ctx,
      'conversations.replies',
      { channel: ctx.inputs.channel, ts: ctx.inputs.ts, limit: '200' },
    );
    return { ok: res.ok, messages: res.messages, has_more: res.has_more ?? false };
  },
});

export const getMessage = defineUnit({
  key: 'get_message',
  displayName: 'Get Message by Timestamp',
  description: 'Retrieve a single message by its timestamp (conversations.history).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    channel: z.string().meta({ title: 'Channel', description: 'Channel containing the message.' }),
    ts: z.string().meta({ title: 'Message timestamp', description: 'The ts of the message.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { channel: loadChannels },
  run: async (ctx) => {
    const res = await slackApiGet<{ ok: boolean; messages?: Record<string, unknown>[] }>(
      ctx,
      'conversations.history',
      {
        channel: ctx.inputs.channel,
        latest: ctx.inputs.ts,
        oldest: ctx.inputs.ts,
        inclusive: 'true',
        limit: '1',
      },
    );
    const message = res.messages?.[0] ?? null;
    return { found: message !== null, message };
  },
});

export const findChannel = defineUnit({
  key: 'find_channel',
  displayName: 'Find Public Channel',
  description: 'Find a channel by name or ID (conversations.list).',
  category: 'communication',
  version: 1,
  auth: { type: 'botToken', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    name: z.string().min(1).meta({
      title: 'Channel name or ID',
      description: 'The channel name (with or without #) or its ID (e.g. C0123ABCD).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const want = ctx.inputs.name.trim().replace(/^#/, '').toLowerCase();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const params: Record<string, string> = {
        types: 'public_channel,private_channel',
        exclude_archived: 'false',
        limit: '200',
      };
      if (cursor) params.cursor = cursor;
      const body = await slackApiGet<{
        ok: boolean;
        channels?: { id: string; name?: string }[];
        response_metadata?: { next_cursor?: string };
      }>(ctx, 'conversations.list', params);
      const match = (body.channels ?? []).find(
        (c) => c.id.toLowerCase() === want || (c.name ?? '').toLowerCase() === want,
      );
      if (match) return { found: true, channel: match };
      const next = body.response_metadata?.next_cursor;
      cursor = next && next.length > 0 ? next : undefined;
      if (!cursor) break;
    }
    return { found: false, channel: null };
  },
});

export const slackUnits = [
  // Messaging
  sendWebhook,
  postMessage,
  sendDm,
  updateMessage,
  deleteMessage,
  scheduleMessage,
  cancelScheduledMessage,
  addReaction,
  // Channels
  createChannel,
  inviteToChannel,
  removeFromChannel,
  archiveConversation,
  setChannelTopic,
  // Searches & lookups
  findUserByEmail,
  findChannel,
  getConversation,
  getPermalink,
  getMessage,
  getThreadReplies,
] as const;
