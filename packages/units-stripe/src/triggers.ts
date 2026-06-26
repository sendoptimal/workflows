/**
 * Stripe webhook triggers.
 *
 * Stripe delivers MANY event types to ONE account-level endpoint, so this pack
 * uses `webhookScope: 'connection'`: the platform registers a SINGLE Stripe
 * webhook endpoint per connection (`syncWebhookEndpoint`), subscribed to the
 * union of events across all of that account's Stripe-triggered flows, and fans
 * each inbound delivery out to the matching triggers via `filter()`
 * (`payload.type === <event>`). This removes Stripe's 16-endpoint-per-account
 * cap (one endpoint per account instead of one per flow+event).
 *
 * Verification follows Stripe's documented scheme
 * (https://docs.stripe.com/webhooks/signature): the `Stripe-Signature` header is
 * `t=<ts>,v1=<sig>[,v1=<sig>…]` and the signed payload is `${t}.${rawBody}`. We
 * delegate to the SDK's `verifyStripeSignature`, which checks every `v1` (so key
 * rotation doesn't break live endpoints) and enforces a 5-minute timestamp
 * tolerance against replay.
 *
 * Stripe delivers at-least-once and out-of-order and retries non-2xx for up to
 * 3 days (https://docs.stripe.com/webhooks#best-practices), so `dedupeKey`
 * returns the event's `id` (`evt_…`) — the platform collapses redeliveries of
 * the same event to a single flow run (per trigger).
 */
import { z } from 'zod';
import { defineTrigger, requireConnectionField, verifyStripeSignature } from '@ncb/sdk';
import type {
  FieldsConnection,
  TriggerSampleContext,
  WebhookLifecycleContext,
  WebhookRegistration,
  WebhookVerifyContext,
} from '@ncb/sdk';

const STRIPE_API = 'https://api.stripe.com/v1';

/** The connection credential type for this pack (API-key auth scheme). */
type StripeConnection = FieldsConnection;

function requireSecretKey(connection: unknown): string {
  return requireConnectionField(connection, 'secretKey', 'Stripe secret key');
}

// ─── Webhook lifecycle (connection-scoped: one shared endpoint per account) ───

/**
 * Create-or-update the account's single Stripe webhook endpoint to be subscribed
 * to exactly `ctx.events`. On create Stripe returns the signing secret; on
 * update it does not, so we omit `signingKey` to keep the stored one.
 * Docs: https://docs.stripe.com/api/webhook_endpoints
 */
async function syncWebhookEndpoint(
  ctx: WebhookLifecycleContext<StripeConnection> & {
    events: string[];
    existing?: { externalId: string; externalUri: string | null };
  },
): Promise<WebhookRegistration> {
  const secretKey = requireSecretKey(ctx.connection);
  const form = new URLSearchParams();
  for (const e of ctx.events) form.append('enabled_events[]', e);

  const updating = Boolean(ctx.existing?.externalId);
  if (!updating) {
    form.append('url', ctx.callbackUrl);
    form.append('description', `Workflows shared endpoint (${ctx.publicId.slice(0, 8)})`);
  }
  const url = updating
    ? `${STRIPE_API}/webhook_endpoints/${ctx.existing!.externalId}`
    : `${STRIPE_API}/webhook_endpoints`;

  const res = await ctx.fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  if (res.status < 200 || res.status >= 300) {
    const text = await res.text();
    throw new Error(
      `Stripe webhook ${updating ? 'update' : 'create'} failed (${String(res.status)}): ${text.slice(0, 300)}`,
    );
  }
  const body = await res.json<{ id?: string; secret?: string }>();
  if (!body.id) {
    throw new Error('Stripe: webhook_endpoint response missing id');
  }
  return {
    externalId: body.id,
    externalUri: `${STRIPE_API}/webhook_endpoints/${body.id}`,
    // Secret is only returned on create — omit on update to keep the stored one.
    ...(body.secret ? { signingKey: body.secret } : {}),
  };
}

async function unregister(
  ctx: WebhookLifecycleContext<StripeConnection> & {
    externalId: string;
    externalUri: string | null;
  },
): Promise<void> {
  const secretKey = requireSecretKey(ctx.connection);
  const uri = ctx.externalUri ?? `${STRIPE_API}/webhook_endpoints/${ctx.externalId}`;
  const res = await ctx.fetch(uri, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`Stripe webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

/**
 * Verify the `Stripe-Signature` header. The SDK helper throws on any failure
 * (malformed header, stale timestamp, no matching signature); a webhook
 * trigger's verify() must return a boolean, so we translate.
 */
function verify(ctx: WebhookVerifyContext): boolean {
  if (!ctx.signingKey) return false;
  const header = ctx.headers['stripe-signature'];
  if (!header) return false;
  try {
    verifyStripeSignature({
      secret: ctx.signingKey,
      body: new TextDecoder().decode(ctx.rawBody),
      header,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Stripe identifies duplicates by the event `id` (`evt_…`) in the body, not via
 * an Idempotency-Key header, so derive the dedupe key from the payload.
 */
function dedupeKey(payload: unknown): string | null {
  const id = (payload as { id?: unknown } | null)?.id;
  return typeof id === 'string' ? id : null;
}

/**
 * Pull recent real events of this type from the Events API so "Test" uses live
 * data shaped exactly like the webhook payload (the full Event envelope).
 * Docs: https://docs.stripe.com/api/events/list
 */
function makeSamples(stripeEvent: string) {
  return async (ctx: TriggerSampleContext<StripeConnection>): Promise<unknown[]> => {
    const secretKey = requireSecretKey(ctx.connection);
    const params = new URLSearchParams({ type: stripeEvent, limit: '5' });
    const res = await ctx.fetch(`${STRIPE_API}/events?${params.toString()}`, {
      headers: { Authorization: `Bearer ${secretKey}` },
    });
    if (res.status < 200 || res.status >= 300) return [];
    const body = await res.json<{ data?: unknown[] }>();
    return (body.data ?? []).slice(0, 3);
  };
}

// ─── Trigger factory ──────────────────────────────────────────────────────
//
// All triggers pass the full Stripe Event through untouched (z.unknown()) so the
// VariablePicker walks every field (id, type, data.object.*, …) automatically.

function webhookTrigger(args: {
  key: string;
  displayName: string;
  description: string;
  stripeEvent: string;
}) {
  return defineTrigger<z.ZodTypeAny, StripeConnection>({
    key: args.key,
    displayName: args.displayName,
    description: args.description,
    type: 'webhook',
    setupEventLabel: 'Event',
    // One shared endpoint per Stripe account; the platform fans out by type.
    webhookScope: 'connection',
    webhookEvent: args.stripeEvent,
    syncWebhookEndpoint,
    unregister,
    verify,
    // Route the shared endpoint's deliveries: this trigger only wants its event.
    filter: ({ payload }) => (payload as { type?: unknown } | null)?.type === args.stripeEvent,
    dedupeKey,
    fetchSamples: makeSamples(args.stripeEvent),
    sampleSchema: z.unknown(),
  });
}

// ─── Triggers (event names verified against docs.stripe.com/api/events/types) ──

// Payments
export const paymentIntentSucceeded = webhookTrigger({
  key: 'payment_intent_succeeded',
  displayName: 'Payment Intent Succeeded',
  description: 'Triggers when a PaymentIntent completes payment successfully.',
  stripeEvent: 'payment_intent.succeeded',
});

export const paymentIntentFailed = webhookTrigger({
  key: 'payment_intent_failed',
  displayName: 'Payment Intent Failed',
  description: 'Triggers when a PaymentIntent fails to complete payment.',
  stripeEvent: 'payment_intent.payment_failed',
});

export const chargeSucceeded = webhookTrigger({
  key: 'charge_succeeded',
  displayName: 'Charge Succeeded',
  description: 'Triggers when a charge is successful.',
  stripeEvent: 'charge.succeeded',
});

export const chargeRefunded = webhookTrigger({
  key: 'charge_refunded',
  displayName: 'Charge Refunded',
  description: 'Triggers when a charge is refunded (full or partial).',
  stripeEvent: 'charge.refunded',
});

// Checkout
export const checkoutSessionCompleted = webhookTrigger({
  key: 'checkout_session_completed',
  displayName: 'Checkout Session Completed',
  description: 'Triggers when a Checkout Session completes successfully.',
  stripeEvent: 'checkout.session.completed',
});

export const checkoutSessionExpired = webhookTrigger({
  key: 'checkout_session_expired',
  displayName: 'Checkout Session Expired',
  description: 'Triggers when a Checkout Session expires before completion.',
  stripeEvent: 'checkout.session.expired',
});

// Subscriptions
export const subscriptionCreated = webhookTrigger({
  key: 'subscription_created',
  displayName: 'Subscription Created',
  description: 'Triggers when a customer subscription is created.',
  stripeEvent: 'customer.subscription.created',
});

export const subscriptionUpdated = webhookTrigger({
  key: 'subscription_updated',
  displayName: 'Subscription Updated',
  description: 'Triggers when a customer subscription changes (plan, status, etc.).',
  stripeEvent: 'customer.subscription.updated',
});

export const subscriptionDeleted = webhookTrigger({
  key: 'subscription_deleted',
  displayName: 'Subscription Canceled',
  description: 'Triggers when a customer subscription ends or is canceled.',
  stripeEvent: 'customer.subscription.deleted',
});

export const subscriptionTrialWillEnd = webhookTrigger({
  key: 'subscription_trial_will_end',
  displayName: 'Subscription Trial Will End',
  description: 'Triggers ~3 days before a subscription trial ends.',
  stripeEvent: 'customer.subscription.trial_will_end',
});

// Invoices
export const invoicePaid = webhookTrigger({
  key: 'invoice_paid',
  displayName: 'Invoice Paid',
  description: 'Triggers when an invoice is paid (payment succeeded or marked paid).',
  stripeEvent: 'invoice.paid',
});

export const invoicePaymentFailed = webhookTrigger({
  key: 'invoice_payment_failed',
  displayName: 'Invoice Payment Failed',
  description: 'Triggers when an invoice payment attempt fails.',
  stripeEvent: 'invoice.payment_failed',
});

// Customers
export const customerCreated = webhookTrigger({
  key: 'customer_created',
  displayName: 'Customer Created',
  description: 'Triggers when a new customer is created.',
  stripeEvent: 'customer.created',
});

export const customerUpdated = webhookTrigger({
  key: 'customer_updated',
  displayName: 'Customer Updated',
  description: 'Triggers when a customer is updated.',
  stripeEvent: 'customer.updated',
});

export const customerDeleted = webhookTrigger({
  key: 'customer_deleted',
  displayName: 'Customer Deleted',
  description: 'Triggers when a customer is deleted.',
  stripeEvent: 'customer.deleted',
});

export const stripeTriggers = [
  paymentIntentSucceeded,
  paymentIntentFailed,
  chargeSucceeded,
  chargeRefunded,
  checkoutSessionCompleted,
  checkoutSessionExpired,
  subscriptionCreated,
  subscriptionUpdated,
  subscriptionDeleted,
  subscriptionTrialWillEnd,
  invoicePaid,
  invoicePaymentFailed,
  customerCreated,
  customerUpdated,
  customerDeleted,
] as const;
