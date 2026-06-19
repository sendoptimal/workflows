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
    email: z
      .string()
      .email()
      .optional()
      .meta({ title: 'Email', description: "The customer's email address." }),
    name: z.string().optional().meta({ title: 'Name', description: "The customer's full name." }),
    description: z.string().optional().meta({
      title: 'Description',
      description: 'An internal note about this customer (not shown to the customer).',
    }),
    phone: z
      .string()
      .optional()
      .meta({ title: 'Phone', description: "The customer's phone number." }),
    metadata: z.record(z.string(), z.string()).optional().meta({
      title: 'Metadata',
      description: 'Optional key-value pairs to store extra information on the customer.',
    }),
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
    customer_id: z.string().meta({
      title: 'Customer',
      description: 'The Stripe customer ID, e.g. cus_123. Find it in your Stripe dashboard.',
    }),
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
    amount: z.number().int().positive().meta({
      title: 'Amount',
      description:
        'Amount to charge, in the currency’s smallest unit (e.g. 1000 = $10.00 for USD).',
    }),
    currency: z.string().default('usd').meta({
      title: 'Currency',
      description: 'Three-letter ISO currency code, e.g. usd or eur.',
    }),
    customer: z.string().optional().meta({
      title: 'Customer',
      description: 'Optional Stripe customer ID to attach this payment to, e.g. cus_123.',
    }),
    description: z.string().optional().meta({
      title: 'Description',
      description: 'An optional note describing the payment.',
    }),
    receipt_email: z.string().email().optional().meta({
      title: 'Receipt Email',
      description: 'Email address to send the payment receipt to.',
    }),
    metadata: z.record(z.string(), z.string()).optional().meta({
      title: 'Metadata',
      description: 'Optional key-value pairs to store extra information on the payment.',
    }),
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
      payment_intent: z.string().optional().meta({
        title: 'Payment Intent',
        description: 'The PaymentIntent ID to refund, e.g. pi_123. Provide this or a Charge.',
      }),
      charge: z.string().optional().meta({
        title: 'Charge',
        description: 'The Charge ID to refund, e.g. ch_123. Provide this or a Payment Intent.',
      }),
      amount: z.number().int().positive().optional().meta({
        title: 'Amount',
        description:
          'Partial amount to refund, in the currency’s smallest unit. Leave empty for a full refund.',
      }),
      reason: z.enum(['duplicate', 'fraudulent', 'requested_by_customer']).optional().meta({
        title: 'Reason',
        description: 'Optional reason for the refund.',
      }),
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
    limit: z.number().int().min(1).max(100).default(10).meta({
      title: 'Limit',
      description: 'Maximum number of charges to return (1–100).',
    }),
    customer: z.string().optional().meta({
      title: 'Customer',
      description: 'Optional Stripe customer ID to filter charges by, e.g. cus_123.',
    }),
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
    mode: z.enum(['payment', 'subscription', 'setup']).default('payment').meta({
      title: 'Mode',
      description:
        'Checkout mode: payment (one-time), subscription (recurring), or setup (save a card).',
    }),
    price: z.string().meta({
      title: 'Price',
      description:
        'The Stripe price ID to charge, e.g. price_123. Find it in your Stripe dashboard.',
    }),
    quantity: z.number().int().min(1).default(1).meta({
      title: 'Quantity',
      description: 'How many units of the price to purchase.',
    }),
    success_url: z.string().url().meta({
      title: 'Success URL',
      description: 'Where to redirect the customer after a successful payment.',
    }),
    cancel_url: z.string().url().optional().meta({
      title: 'Cancel URL',
      description: 'Where to redirect the customer if they cancel checkout.',
    }),
    customer: z.string().optional().meta({
      title: 'Customer',
      description: 'Optional existing Stripe customer ID to attach, e.g. cus_123.',
    }),
    customer_email: z.string().email().optional().meta({
      title: 'Customer Email',
      description: 'Pre-fill the checkout page with this email address.',
    }),
    metadata: z.record(z.string(), z.string()).optional().meta({
      title: 'Metadata',
      description: 'Optional key-value pairs to store extra information on the session.',
    }),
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
    subscription_id: z.string().meta({
      title: 'Subscription',
      description: 'The Stripe subscription ID to cancel, e.g. sub_123.',
    }),
    at_period_end: z.boolean().default(false).meta({
      title: 'Cancel At Period End',
      description: 'If on, cancel at the end of the current billing period instead of immediately.',
    }),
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
