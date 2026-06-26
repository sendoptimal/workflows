/**
 * Flodesk webhook triggers.
 *
 * Flodesk exposes webhook CRUD (POST/GET/PUT/DELETE /v1/webhooks) with three
 * event types — `subscriber.created`, `subscriber.added_to_segment`,
 * `subscriber.unsubscribed` — matching Zapier's three Flodesk triggers. We use
 * the platform's isolated webhook scope: each flow registers its own Flodesk
 * webhook subscribed to a single event, pointed at the unguessable
 * `/hooks/<publicId>` callback URL.
 *
 * NOTE ON VERIFICATION: Flodesk's public docs do not document a webhook
 * signature/HMAC scheme, so we intentionally declare NO `verify()`. The
 * platform then trusts the unguessable per-flow callback URL as the credential
 * (the same posture used for other unsigned providers). If Flodesk later
 * documents a signature, add a `verify()` using the SDK HMAC helpers.
 */
import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { assertOk, defineTrigger, requireConnectionField } from '@ncb/sdk';
import type {
  FieldsConnection,
  TriggerSampleContext,
  WebhookLifecycleContext,
  WebhookRegistration,
} from '@ncb/sdk';

const FLODESK_API = 'https://api.flodesk.com/v1';

type FlodeskConnection = FieldsConnection;

function authHeader(connection: unknown): string {
  const key = requireConnectionField(connection, 'apiKey', 'Flodesk API key');
  return `Basic ${Buffer.from(`${key}:`).toString('base64')}`;
}

// ─── Webhook lifecycle (isolated: one Flodesk webhook per flow + event) ───────

function makeRegister(flodeskEvent: string) {
  return async (ctx: WebhookLifecycleContext<FlodeskConnection>): Promise<WebhookRegistration> => {
    const res = await ctx.fetch(`${FLODESK_API}/webhooks`, {
      method: 'POST',
      headers: { Authorization: authHeader(ctx.connection), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `Workflows ${flodeskEvent} (${ctx.publicId.slice(0, 8)})`,
        post_url: ctx.callbackUrl,
        events: [flodeskEvent],
      }),
    });
    await assertOk(res, { provider: 'Flodesk', action: 'create webhook' });
    const body = await res.json<{ id?: string }>();
    if (!body.id) throw new Error('Flodesk: webhook response missing id');
    return { externalId: body.id, externalUri: `${FLODESK_API}/webhooks/${body.id}` };
  };
}

async function unregister(
  ctx: WebhookLifecycleContext<FlodeskConnection> & {
    externalId: string;
    externalUri: string | null;
  },
): Promise<void> {
  const uri = ctx.externalUri ?? `${FLODESK_API}/webhooks/${ctx.externalId}`;
  const res = await ctx.fetch(uri, {
    method: 'DELETE',
    headers: { Authorization: authHeader(ctx.connection) },
  });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`Flodesk webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

/**
 * Idempotency key from the real Flodesk webhook payload
 * (`{ event_name, event_time, subscriber: { id }, webhook_id, segment? }`).
 * Flodesk may redeliver on non-2xx, so we collapse on event + subscriber + time.
 */
function dedupeKey(payload: unknown): string {
  const p = payload as {
    event_name?: string;
    event_time?: string;
    subscriber?: { id?: string; email?: string };
  } | null;
  const sub = p?.subscriber?.id ?? p?.subscriber?.email ?? '';
  const key = [p?.event_name, sub, p?.event_time].filter(Boolean).join('/');
  return key || JSON.stringify(payload);
}

/**
 * Pull a few recent subscribers and wrap them in the real webhook envelope so
 * the builder's Test step and variable picker match live deliveries.
 */
function makeSamples(flodeskEvent: string) {
  return async (ctx: TriggerSampleContext<FlodeskConnection>): Promise<unknown[]> => {
    const res = await ctx.fetch(`${FLODESK_API}/subscribers?per_page=3`, {
      headers: { Authorization: authHeader(ctx.connection) },
    });
    if (res.status < 200 || res.status >= 300) return [];
    const body = await res.json<{ data?: unknown[] }>();
    const data = Array.isArray(body) ? (body as unknown[]) : (body.data ?? []);
    return data.slice(0, 3).map((subscriber) => ({
      event_name: flodeskEvent,
      event_time: new Date().toISOString(),
      subscriber,
      webhook_id: 'sample',
    }));
  };
}

// ─── Triggers ─────────────────────────────────────────────────────────────────

export const subscriberCreated = defineTrigger<z.ZodTypeAny, FlodeskConnection>({
  key: 'subscriber_created',
  displayName: 'Subscriber Created',
  description: 'Triggers when a new subscriber is added to Flodesk.',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  register: makeRegister('subscriber.created'),
  unregister,
  dedupeKey,
  fetchSamples: makeSamples('subscriber.created'),
  sampleSchema: z.unknown(),
});

export const subscriberAddedToSegment = defineTrigger<z.ZodTypeAny, FlodeskConnection>({
  key: 'subscriber_added_to_segment',
  displayName: 'Subscriber Added to Segment',
  description: 'Triggers when a subscriber is added to a segment.',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  register: makeRegister('subscriber.added_to_segment'),
  unregister,
  dedupeKey,
  fetchSamples: makeSamples('subscriber.added_to_segment'),
  sampleSchema: z.unknown(),
});

export const subscriberUnsubscribed = defineTrigger<z.ZodTypeAny, FlodeskConnection>({
  key: 'subscriber_unsubscribed',
  displayName: 'Subscriber Unsubscribed',
  description: 'Triggers when a subscriber opts out.',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  register: makeRegister('subscriber.unsubscribed'),
  unregister,
  dedupeKey,
  fetchSamples: makeSamples('subscriber.unsubscribed'),
  sampleSchema: z.unknown(),
});

export const flodeskTriggers = [
  subscriberCreated,
  subscriberAddedToSegment,
  subscriberUnsubscribed,
] as const;
