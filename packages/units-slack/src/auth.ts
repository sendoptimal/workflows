import { z } from 'zod';
import { defineAuthScheme } from '@ncb/sdk';

/**
 * Slack has two distinct ways to post a message, and they need different
 * credentials — so this pack declares two auth schemes and each unit references
 * the one it needs via `auth.type`.
 *
 * 1. Bot token (Web API) — full power: any channel, DMs, threads, Block Kit.
 *    Docs: https://docs.slack.dev/authentication/tokens (bot tokens start `xoxb-`).
 *    Scopes the units/triggers here need (add them under "OAuth & Permissions"
 *    on your app at https://api.slack.com/apps):
 *      - chat:write        — post/update/delete/schedule messages
 *      - channels:read      — list public channels (conversations.list)
 *      - groups:read        — list private channels
 *      - im:read, mpim:read — list DMs / group DMs in the channel picker
 *      - im:write           — open a DM channel (conversations.open) for Send DM
 *      - users:read         — list users for the user picker
 *      - users:read.email   — Find User by Email (users.lookupByEmail)
 *      - reactions:write    — add emoji reactions
 *      - channels:manage, groups:write — create/archive channels, invite/remove
 *                             members, set topic (public + private)
 *      - channels:history, groups:history, im:history, mpim:history — read
 *                             messages for the New Message trigger, Get Message,
 *                             and Retrieve Thread Messages
 *    Scope refs: https://docs.slack.dev/reference/scopes
 */
export const slackBotToken = defineAuthScheme({
  key: 'botToken',
  displayName: 'Slack Bot Token',
  type: 'apikey',
  description:
    'Create an app at https://api.slack.com/apps, add the bot scopes chat:write, ' +
    'channels:read, groups:read, im:read, mpim:read, im:write, users:read and ' +
    'reactions:write, install it to your workspace, then paste the "Bot User ' +
    'OAuth Token" (starts with xoxb-).',
  fields: z.object({
    botToken: z
      .string()
      .min(20)
      .regex(/^xoxb-/, 'Slack bot tokens start with "xoxb-"')
      .meta({
        title: 'Bot User OAuth Token',
        description: 'The xoxb- token from your Slack app’s "OAuth & Permissions" page.',
        writeOnly: true,
      }),
  }),
});

/**
 * 2. Incoming webhook — the simplest path: POST a JSON payload to a per-channel
 *    webhook URL. Supports the full `text` + Block Kit `blocks` payload, but
 *    CANNOT override the channel, username or icon — those are fixed by the
 *    webhook when it is created.
 *    Docs: https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/
 *    URL shape: https://hooks.slack.com/services/T0000/B0000/XXXX
 */
export const slackWebhookUrl = defineAuthScheme({
  key: 'webhookUrl',
  displayName: 'Slack Incoming Webhook',
  type: 'custom-header',
  description:
    'Paste an Incoming Webhook URL (https://hooks.slack.com/services/…) from your ' +
    'Slack app. Note: the destination channel, username and icon are fixed by the ' +
    'webhook itself and cannot be overridden per message.',
  fields: z.object({
    webhookUrl: z
      .string()
      .url()
      .regex(/^https:\/\/hooks\.slack\.com\//, 'Must be a https://hooks.slack.com/… URL')
      .meta({
        title: 'Webhook URL',
        description: 'Your Slack Incoming Webhook URL.',
        writeOnly: true,
      }),
  }),
});
