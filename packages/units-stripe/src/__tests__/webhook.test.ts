import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { chargeSucceeded } from '../triggers.js';

function stripeSig(key: string, t: string, body: string): string {
  return createHmac('sha256', key).update(`${t}.${body}`).digest('hex');
}

function getVerify() {
  const def = chargeSucceeded;
  if (def.type !== 'webhook' || !def.verify)
    throw new Error('expected a webhook trigger with verify()');
  return def.verify;
}

function getDedupe() {
  const def = chargeSucceeded;
  if (def.type !== 'webhook' || !def.dedupeKey)
    throw new Error('expected a webhook trigger with dedupeKey()');
  return def.dedupeKey;
}

describe('Stripe webhook verify()', () => {
  const key = 'whsec_test_signing_secret';
  // Stripe enforces a 5-minute timestamp tolerance, so use "now".
  const t = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({
    id: 'evt_123',
    type: 'charge.succeeded',
    data: { object: { id: 'ch_1' } },
  });
  const verify = getVerify();

  it('accepts a correctly signed payload', () => {
    const sig = stripeSig(key, t, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'stripe-signature': `t=${t},v1=${sig}` },
        signingKey: key,
      }),
    ).toBe(true);
  });

  it('accepts when any of multiple v1 signatures matches (key rotation)', () => {
    const sig = stripeSig(key, t, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'stripe-signature': `t=${t},v1=deadbeef,v1=${sig}` },
        signingKey: key,
      }),
    ).toBe(true);
  });

  it('rejects a tampered body', () => {
    const sig = stripeSig(key, t, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(`${body} tampered`),
        headers: { 'stripe-signature': `t=${t},v1=${sig}` },
        signingKey: key,
      }),
    ).toBe(false);
  });

  it('rejects a stale timestamp (replay protection)', () => {
    const stale = String(Math.floor(Date.now() / 1000) - 60 * 60);
    const sig = stripeSig(key, stale, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'stripe-signature': `t=${stale},v1=${sig}` },
        signingKey: key,
      }),
    ).toBe(false);
  });

  it('rejects when no signing key is stored', () => {
    const sig = stripeSig(key, t, body);
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'stripe-signature': `t=${t},v1=${sig}` },
        signingKey: null,
      }),
    ).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verify({ rawBody: new TextEncoder().encode(body), headers: {}, signingKey: key })).toBe(
      false,
    );
  });
});

describe('Stripe webhook dedupeKey()', () => {
  const dedupeKey = getDedupe();

  it('returns the event id', () => {
    expect(dedupeKey({ id: 'evt_abc', type: 'charge.succeeded' })).toBe('evt_abc');
  });

  it('returns null when no id present', () => {
    expect(dedupeKey({ type: 'charge.succeeded' })).toBeNull();
    expect(dedupeKey(null)).toBeNull();
  });
});

// ─── Connection-scoped (shared endpoint) behaviour ──────────────────────────

describe('Stripe is connection-scoped', () => {
  it('declares webhookScope + webhookEvent for fan-out', () => {
    expect(chargeSucceeded.type).toBe('webhook');
    if (chargeSucceeded.type !== 'webhook') return;
    expect(chargeSucceeded.webhookScope).toBe('connection');
    expect(chargeSucceeded.webhookEvent).toBe('charge.succeeded');
    expect(typeof chargeSucceeded.syncWebhookEndpoint).toBe('function');
  });
});

describe('Stripe filter() routes by event type', () => {
  function getFilter() {
    if (chargeSucceeded.type !== 'webhook' || !chargeSucceeded.filter)
      throw new Error('expected filter()');
    return chargeSucceeded.filter;
  }
  const filter = getFilter();

  it('accepts only its own event type', async () => {
    expect(await filter({ payload: { type: 'charge.succeeded' }, nodeInputs: {} })).toBe(true);
    expect(await filter({ payload: { type: 'invoice.paid' }, nodeInputs: {} })).toBe(false);
    expect(await filter({ payload: null, nodeInputs: {} })).toBe(false);
  });
});

describe('Stripe syncWebhookEndpoint()', () => {
  function getSync() {
    if (chargeSucceeded.type !== 'webhook' || !chargeSucceeded.syncWebhookEndpoint) {
      throw new Error('expected syncWebhookEndpoint()');
    }
    return chargeSucceeded.syncWebhookEndpoint;
  }
  const sync = getSync();
  const connection = { kind: 'apikey' as const, fields: { secretKey: 'sk_test_x' } };

  // Minimal SafeFetch stub that records the call and returns a Stripe-shaped body.
  function fakeFetch(body: Record<string, unknown>, calls: { url: string; body: string }[]) {
    return ((url: string, init?: { body?: string }) => {
      calls.push({ url, body: init?.body ?? '' });
      return Promise.resolve({
        status: 200,
        json: () => Promise.resolve(body),
        text: () => Promise.resolve(''),
      });
    }) as unknown as Parameters<typeof sync>[0]['fetch'];
  }

  it('creates the endpoint with the event union + url, returning id + secret', async () => {
    const calls: { url: string; body: string }[] = [];
    const reg = await sync({
      connection,
      connectionMeta: {},
      callbackUrl: 'https://app.example.com/hooks/abc123def456',
      publicId: 'abc123def456',
      fetch: fakeFetch({ id: 'we_1', secret: 'whsec_new' }, calls),
      nodeInputs: {},
      events: ['charge.succeeded', 'invoice.paid'],
    });

    expect(reg.externalId).toBe('we_1');
    expect(reg.signingKey).toBe('whsec_new');
    expect(calls[0]!.url).toBe('https://api.stripe.com/v1/webhook_endpoints');
    expect(calls[0]!.body).toContain('enabled_events%5B%5D=charge.succeeded');
    expect(calls[0]!.body).toContain('enabled_events%5B%5D=invoice.paid');
    expect(calls[0]!.body).toContain('url=');
  });

  it('updates the existing endpoint without url, keeping the stored secret', async () => {
    const calls: { url: string; body: string }[] = [];
    const reg = await sync({
      connection,
      connectionMeta: {},
      callbackUrl: 'https://app.example.com/hooks/abc123def456',
      publicId: 'abc123def456',
      fetch: fakeFetch({ id: 'we_1' }, calls), // update response has no secret
      nodeInputs: {},
      events: ['charge.succeeded'],
      existing: { externalId: 'we_1', externalUri: null },
    });

    expect(reg.externalId).toBe('we_1');
    expect(reg.signingKey).toBeUndefined(); // omitted → platform keeps stored secret
    expect(calls[0]!.url).toBe('https://api.stripe.com/v1/webhook_endpoints/we_1');
    expect(calls[0]!.body).not.toContain('url=');
  });
});
