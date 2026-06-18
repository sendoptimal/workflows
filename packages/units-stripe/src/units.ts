/**
 * Stripe actions. Each unit calls the Stripe REST API
 * (https://docs.stripe.com/api) with the connection's secret key as a Bearer
 * token. Stripe expects `application/x-www-form-urlencoded` bodies with bracket
 * notation for nested fields (e.g. `metadata[order_id]=…`).
 */
import { z } from 'zod';
import { defineUnit, requireConnectionField } from '@ncb/sdk';

const BASE_URL = 'https://api.stripe.com/v1';

function authHeaders(ctx: { connection: unknown }): Record<string, string> {
  const key = requireConnectionField(ctx.connection, 'secretKey', 'Stripe secret key');
  return {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
}

/** Append `metadata[k]=v` pairs in Stripe's form-encoding. */
function appendMetadata(form: URLSearchParams, metadata?: Record<string, string>): void {
  if (!metadata) return;
  for (const [k, v] of Object.entries(metadata)) form.append(`metadata[${k}]`, v);
}

// ─── Customers ──────────────────────────────────────────────────────────────

export const createCustomer = defineUnit({
  key: 'create_customer',
  displayName: 'Create Customer',
  description: 'Create a new Stripe customer.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    email: z.string().email().optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    phone: z.string().optional(),
    metadata: z.record(z.string(), z.string()).optional(),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const form = new URLSearchParams();
    if (ctx.inputs.email) form.append('email', ctx.inputs.email);
    if (ctx.inputs.name) form.append('name', ctx.inputs.name);
    if (ctx.inputs.description) form.append('description', ctx.inputs.description);
    if (ctx.inputs.phone) form.append('phone', ctx.inputs.phone);
    appendMetadata(form, ctx.inputs.metadata);

    const res = await ctx.fetch(`${BASE_URL}/customers`, {
      method: 'POST',
      headers: authHeaders(ctx),
      body: form.toString(),
    });
    return await res.json();
  },
});

export const getCustomer = defineUnit({
  key: 'get_customer',
  displayName: 'Get Customer',
  description: 'Retrieve a Stripe customer by id.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    customer_id: z.string().describe('Stripe customer id (cus_…).'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${BASE_URL}/customers/${encodeURIComponent(ctx.inputs.customer_id)}`,
      {
        headers: authHeaders(ctx),
      },
    );
    return await res.json();
  },
});

// ─── Payments ────────────────────────────────────────────────────────────────

export const createPaymentIntent = defineUnit({
  key: 'create_payment_intent',
  displayName: 'Create Payment Intent',
  description: 'Create a PaymentIntent to collect a payment.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    amount: z
      .number()
      .int()
      .positive()
      .describe('Amount in the currency’s smallest unit (e.g. cents).'),
    currency: z.string().default('usd'),
    customer: z.string().optional().describe('Customer id (cus_…).'),
    description: z.string().optional(),
    receipt_email: z.string().email().optional(),
    metadata: z.record(z.string(), z.string()).optional(),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const form = new URLSearchParams();
    form.append('amount', String(ctx.inputs.amount));
    form.append('currency', ctx.inputs.currency);
    if (ctx.inputs.customer) form.append('customer', ctx.inputs.customer);
    if (ctx.inputs.description) form.append('description', ctx.inputs.description);
    if (ctx.inputs.receipt_email) form.append('receipt_email', ctx.inputs.receipt_email);
    appendMetadata(form, ctx.inputs.metadata);

    const res = await ctx.fetch(`${BASE_URL}/payment_intents`, {
      method: 'POST',
      headers: authHeaders(ctx),
      body: form.toString(),
    });
    return await res.json();
  },
});

export const createRefund = defineUnit({
  key: 'create_refund',
  displayName: 'Create Refund',
  description: 'Refund a charge or PaymentIntent (full or partial).',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z
    .object({
      payment_intent: z.string().optional().describe('PaymentIntent id (pi_…).'),
      charge: z.string().optional().describe('Charge id (ch_…).'),
      amount: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Partial amount in smallest unit; omit for full refund.'),
      reason: z.enum(['duplicate', 'fraudulent', 'requested_by_customer']).optional(),
    })
    .refine((v) => v.payment_intent ?? v.charge, {
      message: 'Provide either payment_intent or charge.',
    }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const form = new URLSearchParams();
    if (ctx.inputs.payment_intent) form.append('payment_intent', ctx.inputs.payment_intent);
    if (ctx.inputs.charge) form.append('charge', ctx.inputs.charge);
    if (ctx.inputs.amount !== undefined) form.append('amount', String(ctx.inputs.amount));
    if (ctx.inputs.reason) form.append('reason', ctx.inputs.reason);

    const res = await ctx.fetch(`${BASE_URL}/refunds`, {
      method: 'POST',
      headers: authHeaders(ctx),
      body: form.toString(),
    });
    return await res.json();
  },
});

export const listCharges = defineUnit({
  key: 'list_charges',
  displayName: 'List Charges',
  description: 'List recent charges, optionally filtered by customer.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    limit: z.number().int().min(1).max(100).default(10),
    customer: z.string().optional().describe('Filter to a customer id (cus_…).'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({ limit: String(ctx.inputs.limit) });
    if (ctx.inputs.customer) params.set('customer', ctx.inputs.customer);
    const res = await ctx.fetch(`${BASE_URL}/charges?${params.toString()}`, {
      headers: authHeaders(ctx),
    });
    return await res.json();
  },
});

// ─── Checkout ────────────────────────────────────────────────────────────────

export const createCheckoutSession = defineUnit({
  key: 'create_checkout_session',
  displayName: 'Create Checkout Session',
  description: 'Create a hosted Stripe Checkout Session for a single price.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    mode: z.enum(['payment', 'subscription', 'setup']).default('payment'),
    price: z.string().describe('Price id (price_…) to charge.'),
    quantity: z.number().int().min(1).default(1),
    success_url: z.string().url(),
    cancel_url: z.string().url().optional(),
    customer: z.string().optional().describe('Existing customer id (cus_…).'),
    customer_email: z.string().email().optional(),
    metadata: z.record(z.string(), z.string()).optional(),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const form = new URLSearchParams();
    form.append('mode', ctx.inputs.mode);
    form.append('success_url', ctx.inputs.success_url);
    if (ctx.inputs.cancel_url) form.append('cancel_url', ctx.inputs.cancel_url);
    form.append('line_items[0][price]', ctx.inputs.price);
    form.append('line_items[0][quantity]', String(ctx.inputs.quantity));
    if (ctx.inputs.customer) form.append('customer', ctx.inputs.customer);
    if (ctx.inputs.customer_email) form.append('customer_email', ctx.inputs.customer_email);
    appendMetadata(form, ctx.inputs.metadata);

    const res = await ctx.fetch(`${BASE_URL}/checkout/sessions`, {
      method: 'POST',
      headers: authHeaders(ctx),
      body: form.toString(),
    });
    return await res.json();
  },
});

// ─── Subscriptions ─────────────────────────────────────────────────────────

export const cancelSubscription = defineUnit({
  key: 'cancel_subscription',
  displayName: 'Cancel Subscription',
  description: 'Cancel a subscription immediately or at period end.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    subscription_id: z.string().describe('Subscription id (sub_…).'),
    at_period_end: z
      .boolean()
      .default(false)
      .describe('If true, cancel at the end of the current billing period instead of now.'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const id = encodeURIComponent(ctx.inputs.subscription_id);
    if (ctx.inputs.at_period_end) {
      // Schedule cancellation: update the subscription rather than delete it.
      const form = new URLSearchParams();
      form.append('cancel_at_period_end', 'true');
      const res = await ctx.fetch(`${BASE_URL}/subscriptions/${id}`, {
        method: 'POST',
        headers: authHeaders(ctx),
        body: form.toString(),
      });
      return await res.json();
    }
    const res = await ctx.fetch(`${BASE_URL}/subscriptions/${id}`, {
      method: 'DELETE',
      headers: authHeaders(ctx),
    });
    return await res.json();
  },
});

export const stripeUnits = [
  createCustomer,
  getCustomer,
  createPaymentIntent,
  createRefund,
  listCharges,
  createCheckoutSession,
  cancelSubscription,
] as const;
