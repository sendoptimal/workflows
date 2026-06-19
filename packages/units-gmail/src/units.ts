import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import {
  GMAIL,
  USER,
  gmailFetch,
  jsonH,
  loadLabels,
  buildRaw,
  parseMessage,
  parsedMessageSchema,
  sendResultSchema,
  collectAttachments,
  type GmailMessage,
} from './gmail.js';

const ICON = 'https://www.gstatic.com/images/branding/product/1x/gmail_2020q4_48dp.png';

// ═══════════════════════════════════════════════════════════════════════════════
// SEND / DRAFT
// ═══════════════════════════════════════════════════════════════════════════════

export const gmailSend = defineUnit({
  key: 'gmail_send',
  displayName: 'Send Email',
  description: 'Send an email through the connected Gmail account.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    to: z
      .string()
      .meta({ title: 'To', description: 'Recipient email address(es), comma-separated' }),
    cc: z.string().optional().meta({ title: 'Cc' }),
    bcc: z.string().optional().meta({ title: 'Bcc' }),
    subject: z.string().meta({ title: 'Subject' }),
    bodyText: z.string().optional().meta({ title: 'Body (plain text)' }),
    bodyHtml: z.string().optional().meta({
      title: 'Body (HTML)',
      description: 'If set, sent as text/html instead of plain text',
    }),
    threadId: z
      .string()
      .optional()
      .meta({ title: 'Thread ID', description: 'Optional: send as a reply within this thread' }),
  }),
  outputs: sendResultSchema,
  run: async (ctx) => {
    const { to, cc, bcc, subject, bodyText, bodyHtml, threadId } = ctx.inputs;
    const raw = buildRaw({ to, cc, bcc, subject, bodyText, bodyHtml });
    const body: Record<string, unknown> = { raw };
    if (threadId) body.threadId = threadId;
    const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/messages/send`, {
      method: 'POST',
      headers: jsonH(ctx),
      body: JSON.stringify(body),
    });
    return res.json();
  },
});

export const gmailCreateDraft = defineUnit({
  key: 'gmail_create_draft',
  displayName: 'Create Draft',
  description: 'Create a draft email without sending it.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    to: z
      .string()
      .meta({ title: 'To', description: 'Recipient email address(es), comma-separated' }),
    cc: z.string().optional().meta({ title: 'Cc' }),
    bcc: z.string().optional().meta({ title: 'Bcc' }),
    subject: z.string().meta({ title: 'Subject' }),
    bodyText: z.string().optional().meta({ title: 'Body (plain text)' }),
    bodyHtml: z.string().optional().meta({
      title: 'Body (HTML)',
      description: 'If set, drafted as text/html instead of plain text',
    }),
    threadId: z
      .string()
      .optional()
      .meta({ title: 'Thread ID', description: 'Optional: draft a reply within this thread' }),
  }),
  outputs: z.object({ id: z.string(), message: sendResultSchema }),
  run: async (ctx) => {
    const { to, cc, bcc, subject, bodyText, bodyHtml, threadId } = ctx.inputs;
    const raw = buildRaw({ to, cc, bcc, subject, bodyText, bodyHtml });
    const message: Record<string, unknown> = { raw };
    if (threadId) message.threadId = threadId;
    const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/drafts`, {
      method: 'POST',
      headers: jsonH(ctx),
      body: JSON.stringify({ message }),
    });
    return res.json();
  },
});

export const gmailReply = defineUnit({
  key: 'gmail_reply',
  displayName: 'Reply to Email',
  description: 'Reply to an existing message, keeping it threaded with proper headers.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    messageId: z.string().meta({ title: 'Message ID', description: 'The message to reply to' }),
    bodyText: z.string().optional().meta({ title: 'Body (plain text)' }),
    bodyHtml: z.string().optional().meta({
      title: 'Body (HTML)',
      description: 'If set, sent as text/html instead of plain text',
    }),
  }),
  outputs: sendResultSchema,
  run: async (ctx) => {
    const { messageId, bodyText, bodyHtml } = ctx.inputs;
    // Read original headers to build a correctly-threaded reply.
    const metaRes = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=From&metadataHeaders=Reply-To`,
    );
    const original = await metaRes.json<GmailMessage & { threadId?: string }>();
    const headers = original.payload?.headers ?? [];
    const get = (name: string): string | undefined =>
      headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;
    const subject = get('Subject') ?? '';
    const messageIdHeader = get('Message-ID');
    const references = get('References');
    const replyTo = get('Reply-To') ?? get('From') ?? '';
    const replySubject = /^re:/i.test(subject) ? subject : `Re: ${subject}`;
    const extraHeaders: Record<string, string> = {};
    if (messageIdHeader) {
      extraHeaders['In-Reply-To'] = messageIdHeader;
      extraHeaders.References = references ? `${references} ${messageIdHeader}` : messageIdHeader;
    }
    const raw = buildRaw({ to: replyTo, subject: replySubject, bodyText, bodyHtml, extraHeaders });
    const body: Record<string, unknown> = { raw };
    if (original.threadId) body.threadId = original.threadId;
    const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/messages/send`, {
      method: 'POST',
      headers: jsonH(ctx),
      body: JSON.stringify(body),
    });
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// LABELS / READ STATE
// ═══════════════════════════════════════════════════════════════════════════════

export const gmailModifyLabels = defineUnit({
  key: 'gmail_modify_labels',
  displayName: 'Add/Remove Labels',
  description: 'Add and/or remove a label on a message.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    messageId: z.string().meta({ title: 'Message ID' }),
    addLabelId: z.string().optional().meta({ title: 'Add Label', description: 'Label to add' }),
    removeLabelId: z
      .string()
      .optional()
      .meta({ title: 'Remove Label', description: 'Label to remove' }),
  }),
  outputs: z.unknown(),
  loadOptions: { addLabelId: loadLabels, removeLabelId: loadLabels },
  run: async (ctx) => {
    const { messageId, addLabelId, removeLabelId } = ctx.inputs;
    const body = {
      addLabelIds: addLabelId ? [addLabelId] : [],
      removeLabelIds: removeLabelId ? [removeLabelId] : [],
    };
    const res = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}/modify`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify(body),
      },
    );
    return res.json();
  },
});

export const gmailMarkRead = defineUnit({
  key: 'gmail_mark_read',
  displayName: 'Mark as Read',
  description: 'Mark a message as read by removing the UNREAD label.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    messageId: z.string().meta({ title: 'Message ID' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { messageId } = ctx.inputs;
    const res = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}/modify`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({ addLabelIds: [], removeLabelIds: ['UNREAD'] }),
      },
    );
    return res.json();
  },
});

export const gmailMarkUnread = defineUnit({
  key: 'gmail_mark_unread',
  displayName: 'Mark as Unread',
  description: 'Mark a message as unread by adding the UNREAD label.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    messageId: z.string().meta({ title: 'Message ID' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { messageId } = ctx.inputs;
    const res = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}/modify`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({ addLabelIds: ['UNREAD'], removeLabelIds: [] }),
      },
    );
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// READ / TRASH
// ═══════════════════════════════════════════════════════════════════════════════

export const gmailGetMessage = defineUnit({
  key: 'gmail_get_message',
  displayName: 'Get Message',
  description: 'Fetch a single message and return its parsed fields (subject, from, body, etc.).',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  // Read-only / idempotent — safe to retry on transient failures.
  retry: { maxAttempts: 3, backoffMs: 500 },
  inputs: z.object({
    messageId: z.string().meta({ title: 'Message ID' }),
    format: z
      .enum(['full', 'metadata', 'minimal'])
      .default('full')
      .meta({ title: 'Format', description: 'How much of the message to fetch' }),
  }),
  outputs: parsedMessageSchema,
  run: async (ctx) => {
    const { messageId, format = 'full' } = ctx.inputs as {
      messageId: string;
      format?: 'full' | 'metadata' | 'minimal';
    };
    const res = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}?format=${format}`,
    );
    const full = await res.json<GmailMessage>();
    return parseMessage(full);
  },
});

export const gmailTrash = defineUnit({
  key: 'gmail_trash',
  displayName: 'Trash Email',
  description: 'Move a message to the trash.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    messageId: z.string().meta({ title: 'Message ID' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { messageId } = ctx.inputs;
    const res = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}/trash`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({}),
      },
    );
    return res.json();
  },
});

export const gmailArchive = defineUnit({
  key: 'gmail_archive',
  displayName: 'Archive Email',
  description: 'Archive a message by removing it from the inbox.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({ messageId: z.string().meta({ title: 'Message ID' }) }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(ctx.inputs.messageId)}/modify`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({ addLabelIds: [], removeLabelIds: ['INBOX'] }),
      },
    );
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// SEARCH / LABELS
// ═══════════════════════════════════════════════════════════════════════════════

export const gmailFindEmail = defineUnit({
  key: 'gmail_find_email',
  displayName: 'Find Email',
  description: 'Search the mailbox with Gmail search syntax and return the matching message(s).',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 500 },
  inputs: z.object({
    query: z.string().meta({
      title: 'Search Query',
      description: 'Gmail search, e.g. from:boss@acme.com is:unread subject:invoice',
    }),
    labelId: z
      .string()
      .optional()
      .meta({ title: 'In Label', description: 'Restrict the search to one label.' }),
    maxResults: z
      .number()
      .int()
      .min(1)
      .max(25)
      .default(1)
      .meta({ title: 'Max Results', description: 'How many matching messages to return.' }),
  }),
  outputs: z.object({
    messages: z.array(parsedMessageSchema),
    resultSizeEstimate: z.number().optional(),
  }),
  loadOptions: { labelId: loadLabels },
  run: async (ctx) => {
    const { query, labelId, maxResults = 1 } = ctx.inputs;
    const params = new URLSearchParams({ q: query, maxResults: String(maxResults) });
    if (labelId) params.append('labelIds', labelId);
    const listRes = await gmailFetch(ctx, `${GMAIL}/users/${USER}/messages?${params.toString()}`);
    const list = await listRes.json<{ messages?: { id: string }[]; resultSizeEstimate?: number }>();
    const ids = (list.messages ?? []).slice(0, maxResults).map((m) => m.id);
    const messages = [];
    for (const id of ids) {
      const res = await gmailFetch(
        ctx,
        `${GMAIL}/users/${USER}/messages/${encodeURIComponent(id)}?format=full`,
      );
      messages.push(parseMessage(await res.json<GmailMessage>()));
    }
    return { messages, resultSizeEstimate: list.resultSizeEstimate };
  },
});

export const gmailCreateLabel = defineUnit({
  key: 'gmail_create_label',
  displayName: 'Create Label',
  description: 'Create a new Gmail label (use "/" for nesting, e.g. Clients/ACME).',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z
      .string()
      .meta({ title: 'Label Name', description: 'Use "/" to nest, e.g. Clients/ACME' }),
    labelListVisibility: z
      .enum(['labelShow', 'labelHide'])
      .default('labelShow')
      .optional()
      .meta({ title: 'Show in Label List' }),
    messageListVisibility: z
      .enum(['show', 'hide'])
      .default('show')
      .optional()
      .meta({ title: 'Show in Message List' }),
  }),
  outputs: z.object({ id: z.string(), name: z.string() }).catchall(z.unknown()),
  run: async (ctx) => {
    const { name, labelListVisibility = 'labelShow', messageListVisibility = 'show' } = ctx.inputs;
    const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/labels`, {
      method: 'POST',
      headers: jsonH(ctx),
      body: JSON.stringify({ name, labelListVisibility, messageListVisibility }),
    });
    return res.json();
  },
});

export const gmailCreateDraftReply = defineUnit({
  key: 'gmail_create_draft_reply',
  displayName: 'Create Draft Reply',
  description:
    'Create a draft that replies to an existing message, kept threaded with proper headers.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    messageId: z.string().meta({ title: 'Message ID', description: 'The message to reply to' }),
    bodyText: z.string().optional().meta({ title: 'Body (plain text)' }),
    bodyHtml: z.string().optional().meta({
      title: 'Body (HTML)',
      description: 'If set, drafted as text/html instead of plain text',
    }),
  }),
  outputs: z.object({ id: z.string(), message: sendResultSchema }),
  run: async (ctx) => {
    const { messageId, bodyText, bodyHtml } = ctx.inputs;
    // Read original headers to build a correctly-threaded reply draft.
    const metaRes = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=From&metadataHeaders=Reply-To`,
    );
    const original = await metaRes.json<GmailMessage & { threadId?: string }>();
    const headers = original.payload?.headers ?? [];
    const get = (name: string): string | undefined =>
      headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;
    const subject = get('Subject') ?? '';
    const messageIdHeader = get('Message-ID');
    const references = get('References');
    const replyTo = get('Reply-To') ?? get('From') ?? '';
    const replySubject = /^re:/i.test(subject) ? subject : `Re: ${subject}`;
    const extraHeaders: Record<string, string> = {};
    if (messageIdHeader) {
      extraHeaders['In-Reply-To'] = messageIdHeader;
      extraHeaders.References = references ? `${references} ${messageIdHeader}` : messageIdHeader;
    }
    const raw = buildRaw({ to: replyTo, subject: replySubject, bodyText, bodyHtml, extraHeaders });
    const message: Record<string, unknown> = { raw };
    if (original.threadId) message.threadId = original.threadId;
    const res = await gmailFetch(ctx, `${GMAIL}/users/${USER}/drafts`, {
      method: 'POST',
      headers: jsonH(ctx),
      body: JSON.stringify({ message }),
    });
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// ATTACHMENTS
// ═══════════════════════════════════════════════════════════════════════════════

export const gmailGetAttachment = defineUnit({
  key: 'gmail_get_attachment',
  displayName: 'Get Attachment by Filename',
  description: 'Find an attachment on a message by filename and return its base64 data + metadata.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 500 },
  inputs: z.object({
    messageId: z.string().meta({ title: 'Message ID' }),
    filename: z.string().meta({
      title: 'Filename',
      description: 'Attachment filename to fetch (exact match, case-insensitive)',
    }),
  }),
  outputs: z.object({
    messageId: z.string(),
    attachmentId: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    size: z.number(),
    // base64url data as returned by Gmail messages.attachments.get.
    data: z.string(),
  }),
  run: async (ctx) => {
    const { messageId, filename } = ctx.inputs;
    const msgRes = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}?format=full`,
    );
    const full = await msgRes.json<GmailMessage>();
    const refs = collectAttachments(full.payload);
    const wanted = filename.toLowerCase();
    const ref = refs.find((r) => r.filename.toLowerCase() === wanted);
    if (!ref) {
      const names = refs.map((r) => r.filename).join(', ') || '(none)';
      throw new Error(`No attachment named "${filename}" on message ${messageId}. Found: ${names}`);
    }
    const attRes = await gmailFetch(
      ctx,
      `${GMAIL}/users/${USER}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(ref.attachmentId)}`,
    );
    const att = await attRes.json<{ data?: string; size?: number }>();
    return {
      messageId,
      attachmentId: ref.attachmentId,
      filename: ref.filename,
      mimeType: ref.mimeType,
      size: att.size ?? ref.size,
      data: att.data ?? '',
    };
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// FIND OR SEND
// ═══════════════════════════════════════════════════════════════════════════════

export const gmailFindOrSendEmail = defineUnit({
  key: 'gmail_find_or_send_email',
  displayName: 'Find or Send Email',
  description: 'Search for an email matching a query; if none is found, send a new email.',
  iconUrl: ICON,
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    query: z.string().meta({
      title: 'Search Query',
      description: 'Gmail search used to look for an existing email, e.g. subject:invoice',
    }),
    to: z
      .string()
      .meta({ title: 'To', description: 'Recipient email address(es), comma-separated' }),
    cc: z.string().optional().meta({ title: 'Cc' }),
    bcc: z.string().optional().meta({ title: 'Bcc' }),
    subject: z.string().meta({ title: 'Subject' }),
    bodyText: z.string().optional().meta({ title: 'Body (plain text)' }),
    bodyHtml: z.string().optional().meta({
      title: 'Body (HTML)',
      description: 'If set, sent as text/html instead of plain text',
    }),
  }),
  outputs: z.object({
    found: z.boolean(),
    message: parsedMessageSchema.nullable(),
    sent: sendResultSchema.nullable(),
  }),
  run: async (ctx) => {
    const { query, to, cc, bcc, subject, bodyText, bodyHtml } = ctx.inputs;
    // Look for an existing match (mirrors gmail_find_email's list+fetch).
    const params = new URLSearchParams({ q: query, maxResults: '1' });
    const listRes = await gmailFetch(ctx, `${GMAIL}/users/${USER}/messages?${params.toString()}`);
    const list = await listRes.json<{ messages?: { id: string }[] }>();
    const firstId = list.messages?.[0]?.id;
    if (firstId) {
      const res = await gmailFetch(
        ctx,
        `${GMAIL}/users/${USER}/messages/${encodeURIComponent(firstId)}?format=full`,
      );
      const message = parseMessage(await res.json<GmailMessage>());
      return { found: true, message, sent: null };
    }
    // None found — send a new email (mirrors gmail_send).
    const raw = buildRaw({ to, cc, bcc, subject, bodyText, bodyHtml });
    const sendRes = await gmailFetch(ctx, `${GMAIL}/users/${USER}/messages/send`, {
      method: 'POST',
      headers: jsonH(ctx),
      body: JSON.stringify({ raw }),
    });
    const sent = await sendRes.json<z.infer<typeof sendResultSchema>>();
    return { found: false, message: null, sent };
  },
});

export const gmailUnits = [
  gmailSend,
  gmailCreateDraft,
  gmailReply,
  gmailCreateDraftReply,
  gmailModifyLabels,
  gmailMarkRead,
  gmailMarkUnread,
  gmailGetMessage,
  gmailGetAttachment,
  gmailFindEmail,
  gmailFindOrSendEmail,
  gmailTrash,
  gmailArchive,
  gmailCreateLabel,
] as const;
