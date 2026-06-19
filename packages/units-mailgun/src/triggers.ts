/**
 * Mailgun event webhook triggers.
 *
 * Each trigger owns one Mailgun event type. Mailgun keys webhooks by event type
 * for the WHOLE domain and allows up to 3 URLs per type — so registration must
 * be APPEND-aware, not a blind POST. At deploy time `register()`:
 *   - GETs the existing webhook for the event type;
 *   - if our callback URL is already attached → no-op;
 *   - if the type exists with room (<3 URLs) → PUT the union of URLs;
 *   - if the type has no webhook yet → POST to create it.
 * `unregister()` is symmetric: PUT the remaining URLs minus ours, or DELETE the
 * whole type when ours was the last URL — so tearing down one flow never kills
 * another flow's deliveries to the same domain+event.
 *
 * Mailgun's webhook signing key is an ACCOUNT-level secret not returned by the
 * create call, so the user pastes it into the connection (`webhookSigningKey`);
 * `register()` returns it as the registration's `signingKey` for the platform to
 * persist and replay into `verify()`.
 *
 * Verification (https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/securing-webhooks):
 * HMAC-SHA256 over `timestamp + token` (no separator), keyed by the signing key,
 * compared to `signature.signature` (hex). Dedupe uses `signature.token`.
 */
import { z } from 'zod';
import { assertOk, defineTrigger, getConnectionField, verifyHmacSha256 } from '@ncb/sdk';
import type {
  FieldsConnection,
  PollContext,
  PollResult,
  TriggerSampleContext,
  WebhookLifecycleContext,
  WebhookRegistration,
  WebhookVerifyContext,
} from '@ncb/sdk';
import { authHeader, baseUrl, mailgunHint, requireDomain } from './client.js';

type MailgunConnection = FieldsConnection;

/** Map a webhook event-type slug to the Events API `event` filter value. */
function eventsApiFilter(eventType: string): string {
  if (eventType === 'permanent_fail' || eventType === 'temporary_fail') return 'failed';
  return eventType;
}

function webhooksUrl(connection: unknown, eventType?: string): string {
  const domain = requireDomain(connection);
  const base = `${baseUrl(connection)}/v3/domains/${encodeURIComponent(domain)}/webhooks`;
  return eventType ? `${base}/${eventType}` : base;
}

/** Current URLs attached to a domain webhook for `eventType`, or null if none exists. */
async function getWebhookUrls(
  ctx: WebhookLifecycleContext<MailgunConnection>,
  eventType: string,
): Promise<string[] | null> {
  const res = await ctx.fetch(webhooksUrl(ctx.connection, eventType), {
    headers: { Authorization: authHeader(ctx.connection) },
  });
  if (res.status === 404) return null;
  await assertOk(res, { provider: 'Mailgun', action: 'read webhook', hint: mailgunHint });
  const body = await res.json<{ webhook?: { urls?: string[] } }>();
  return body.webhook?.urls ?? [];
}

function putUrls(
  ctx: WebhookLifecycleContext<MailgunConnection>,
  eventType: string,
  urls: string[],
) {
  const form = new URLSearchParams();
  for (const u of urls) form.append('url', u);
  return ctx.fetch(webhooksUrl(ctx.connection, eventType), {
    method: 'PUT',
    headers: {
      Authorization: authHeader(ctx.connection),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
}

// ─── Webhook lifecycle ──────────────────────────────────────────────────────

function makeRegister(eventType: string) {
  return async (ctx: WebhookLifecycleContext<MailgunConnection>): Promise<WebhookRegistration> => {
    const signingKey = getConnectionField(ctx.connection, 'webhookSigningKey');
    if (!signingKey) {
      throw new Error(
        'Mailgun event triggers require a Webhook Signing Key on the connection. ' +
          'Add it in Settings → API Keys → Webhook Signing Key and re-enter the credential.',
      );
    }
    const registration: WebhookRegistration = {
      externalId: eventType,
      externalUri: webhooksUrl(ctx.connection, eventType),
      signingKey,
    };

    const existing = await getWebhookUrls(ctx, eventType);
    if (existing === null) {
      // No webhook for this event type yet → create it.
      const form = new URLSearchParams();
      form.append('id', eventType);
      form.append('url', ctx.callbackUrl);
      const res = await ctx.fetch(webhooksUrl(ctx.connection), {
        method: 'POST',
        headers: {
          Authorization: authHeader(ctx.connection),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      await assertOk(res, { provider: 'Mailgun', action: 'create webhook', hint: mailgunHint });
      return registration;
    }
    if (existing.includes(ctx.callbackUrl)) return registration; // already attached
    if (existing.length >= 3) {
      throw new Error(
        `This Mailgun domain already has 3 webhook URLs for "${eventType}" (Mailgun's maximum). ` +
          'Remove one in the Mailgun dashboard, then redeploy.',
      );
    }
    const res = await putUrls(ctx, eventType, [...existing, ctx.callbackUrl]);
    await assertOk(res, { provider: 'Mailgun', action: 'update webhook', hint: mailgunHint });
    return registration;
  };
}

async function unregister(
  ctx: WebhookLifecycleContext<MailgunConnection> & {
    externalId: string;
    externalUri: string | null;
  },
): Promise<void> {
  const eventType = ctx.externalId;
  const existing = await getWebhookUrls(ctx, eventType);
  if (existing === null) return; // already gone
  const remaining = existing.filter((u) => u !== ctx.callbackUrl);
  if (remaining.length === existing.length) return; // ours wasn't attached
  if (remaining.length === 0) {
    const res = await ctx.fetch(webhooksUrl(ctx.connection, eventType), {
      method: 'DELETE',
      headers: { Authorization: authHeader(ctx.connection) },
    });
    if (res.status === 404) return;
    await assertOk(res, { provider: 'Mailgun', action: 'delete webhook', hint: mailgunHint });
    return;
  }
  const res = await putUrls(ctx, eventType, remaining);
  await assertOk(res, { provider: 'Mailgun', action: 'update webhook', hint: mailgunHint });
}

/**
 * Verify the inbound Mailgun signature: HMAC-SHA256 over `timestamp + token`,
 * keyed by the webhook signing key, equal to `signature.signature` (hex).
 */
function verify(ctx: WebhookVerifyContext): boolean {
  if (!ctx.signingKey) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(ctx.rawBody));
  } catch {
    return false;
  }
  const sig = (
    parsed as { signature?: { timestamp?: unknown; token?: unknown; signature?: unknown } } | null
  )?.signature;
  const timestamp = sig?.timestamp;
  const token = sig?.token;
  const signature = sig?.signature;
  if (typeof timestamp !== 'string' || typeof token !== 'string' || typeof signature !== 'string') {
    return false;
  }
  try {
    verifyHmacSha256({ secret: ctx.signingKey, body: timestamp + token, signature });
    return true;
  } catch {
    return false;
  }
}

/** Mailgun's per-delivery `signature.token` is a stable idempotency key. */
function dedupeKey(payload: unknown): string | null {
  const token = (payload as { signature?: { token?: unknown } } | null)?.signature?.token;
  return typeof token === 'string' ? token : null;
}

/**
 * Pull recent real events of this type from the Events API so "Test" uses live
 * data shaped like the webhook payload (wrapped under `event-data`).
 */
function makeSamples(eventType: string) {
  return async (ctx: TriggerSampleContext<MailgunConnection>): Promise<unknown[]> => {
    const domain = requireDomain(ctx.connection);
    const params = new URLSearchParams({ event: eventsApiFilter(eventType), limit: '5' });
    const res = await ctx.fetch(
      `${baseUrl(ctx.connection)}/v3/${encodeURIComponent(domain)}/events?${params.toString()}`,
      { headers: { Authorization: authHeader(ctx.connection) } },
    );
    if (res.status < 200 || res.status >= 300) return [];
    const body = await res.json<{ items?: unknown[] }>();
    return (body.items ?? []).slice(0, 3).map((item) => ({ 'event-data': item }));
  };
}

// ─── Sample schema (the Mailgun webhook envelope) ───────────────────────────

const sampleSchema = z.object({
  signature: z.object({
    timestamp: z.string(),
    token: z.string(),
    signature: z.string(),
  }),
  'event-data': z
    .object({
      event: z.string(),
      id: z.string().optional(),
      timestamp: z.number().optional(),
      'log-level': z.string().optional(),
      recipient: z.string().optional(),
      'recipient-domain': z.string().optional(),
      reason: z.string().optional(),
      severity: z.string().optional(),
      url: z.string().optional(),
      tags: z.array(z.string()).optional(),
      message: z
        .object({
          headers: z
            .object({
              'message-id': z.string().optional(),
              from: z.string().optional(),
              to: z.string().optional(),
              subject: z.string().optional(),
            })
            .catchall(z.unknown()),
        })
        .catchall(z.unknown())
        .optional(),
    })
    .catchall(z.unknown()),
});

// ─── Trigger factory ──────────────────────────────────────────────────────

function webhookTrigger(args: {
  key: string;
  displayName: string;
  description: string;
  eventType: string;
}) {
  return defineTrigger<typeof sampleSchema, MailgunConnection>({
    key: args.key,
    displayName: args.displayName,
    description: args.description,
    type: 'webhook',
    setupEventLabel: 'Event',
    register: makeRegister(args.eventType),
    unregister,
    verify,
    dedupeKey,
    fetchSamples: makeSamples(args.eventType),
    sampleSchema,
  });
}

export const emailDelivered = webhookTrigger({
  key: 'email_delivered',
  displayName: 'Email Delivered',
  description: 'Triggers when Mailgun successfully delivers an email to the recipient server.',
  eventType: 'delivered',
});

export const emailOpened = webhookTrigger({
  key: 'email_opened',
  displayName: 'Email Opened',
  description: 'Triggers when a recipient opens an email (requires open tracking).',
  eventType: 'opened',
});

export const linkClicked = webhookTrigger({
  key: 'link_clicked',
  displayName: 'Link Clicked',
  description: 'Triggers when a recipient clicks a tracked link (requires click tracking).',
  eventType: 'clicked',
});

export const emailBounced = webhookTrigger({
  key: 'email_bounced',
  displayName: 'Email Bounced (Permanent)',
  description: 'Triggers on a permanent delivery failure (hard bounce).',
  eventType: 'permanent_fail',
});

export const emailDeferred = webhookTrigger({
  key: 'email_deferred',
  displayName: 'Email Deferred (Temporary)',
  description: 'Triggers on a transient delivery failure that Mailgun will retry.',
  eventType: 'temporary_fail',
});

export const spamComplaint = webhookTrigger({
  key: 'spam_complaint',
  displayName: 'Spam Complaint',
  description: 'Triggers when a recipient marks an email as spam.',
  eventType: 'complained',
});

export const unsubscribed = webhookTrigger({
  key: 'unsubscribed',
  displayName: 'Unsubscribed',
  description: 'Triggers when a recipient unsubscribes.',
  eventType: 'unsubscribed',
});

// ─── New Mailing List (polling) ─────────────────────────────────────────────
//
// Mailgun has no webhook for mailing-list creation, so this is a polling
// trigger (the same path Zapier's "New List" uses). We page the account's
// lists, key freshness off `created_at`, and persist the newest seen timestamp
// as the cursor. The platform also dedupes on `address`, so a list never fires
// twice even if `created_at` is missing/unparseable on some accounts.

interface RawList {
  address: string;
  name?: string;
  description?: string;
  access_level?: string;
  created_at?: string;
  members_count?: number;
}

const listSampleSchema = z.object({
  address: z.string(),
  name: z.string().optional(),
  description: z.string().optional(),
  access_level: z.string().optional(),
  created_at: z.string().optional(),
  members_count: z.number().optional(),
});

/** Parse a Mailgun RFC-2822 date string to epoch ms; non-parseable → 0. */
function listStamp(list: RawList): number {
  const t = Date.parse(list.created_at ?? '');
  return Number.isNaN(t) ? 0 : t;
}

async function fetchLists(
  ctx: { connection: MailgunConnection; fetch: PollContext<MailgunConnection>['fetch'] },
  limit: number,
): Promise<RawList[]> {
  const res = await ctx.fetch(`${baseUrl(ctx.connection)}/v3/lists/pages?limit=${String(limit)}`, {
    headers: { Authorization: authHeader(ctx.connection) },
  });
  await assertOk(res, { provider: 'Mailgun', action: 'list mailing lists', hint: mailgunHint });
  const body = await res.json<{ items?: RawList[] }>();
  return body.items ?? [];
}

async function pollLists(
  ctx: PollContext<MailgunConnection>,
): Promise<PollResult<z.infer<typeof listSampleSchema>>> {
  const lists = await fetchLists(ctx, 100);
  const maxStamp = lists.reduce((m, l) => Math.max(m, listStamp(l)), 0);
  // First poll establishes the baseline without emitting historical lists.
  if (ctx.cursor === null) return { items: [], nextCursor: String(maxStamp) };
  const cursorMs = Number(ctx.cursor) || 0;
  const fresh = lists
    .filter((l) => listStamp(l) > cursorMs)
    .sort((a, b) => listStamp(a) - listStamp(b));
  return { items: fresh, nextCursor: String(Math.max(cursorMs, maxStamp)) };
}

export const newMailingList = defineTrigger<typeof listSampleSchema, MailgunConnection>({
  key: 'new_mailing_list',
  displayName: 'New Mailing List',
  description: 'Fires when a new mailing list is added to your Mailgun account.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: listSampleSchema,
  dedupeKey: (list) => list.address,
  poll: pollLists,
  fetchSamples: (ctx) => fetchLists(ctx, 3),
});

export const mailgunTriggers = [
  emailDelivered,
  emailOpened,
  linkClicked,
  emailBounced,
  emailDeferred,
  spamComplaint,
  unsubscribed,
  newMailingList,
] as const;
