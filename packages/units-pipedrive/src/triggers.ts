import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type {
  PollContext,
  PollResult,
  WebhookLifecycleContext,
  WebhookRegistration,
  WebhookVerifyContext,
} from '@ncb/sdk';

// ─── Pipedrive webhook lifecycle (the pack owns ALL provider specifics) ──────
// Pipedrive verifies deliveries via HTTP Basic auth (not HMAC) — we generate a
// random password at register time, hand it to Pipedrive, and check the
// `Authorization: Basic` header on each inbound delivery.

interface PipedriveAuth {
  accessToken: string;
  raw?: Record<string, unknown>;
}

const PIPEDRIVE_USER = 'ncb';

/** OAuth tokens carry the company's api domain in `api_domain`; fall back to the default host. */
function apiDomain(ctx: WebhookLifecycleContext<PipedriveAuth>): string {
  const d = ctx.connection.raw?.api_domain;
  return typeof d === 'string' && d ? d.replace(/\/$/, '') : 'https://api.pipedrive.com';
}

function makePipedriveRegister(eventObject: 'deal' | 'person') {
  return async (ctx: WebhookLifecycleContext<PipedriveAuth>): Promise<WebhookRegistration> => {
    const password = randomBytes(24).toString('hex');
    const base = apiDomain(ctx);
    const res = await ctx.fetch(`${base}/v1/webhooks`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.connection.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subscription_url: ctx.callbackUrl,
        event_action: 'added',
        event_object: eventObject,
        http_auth_user: PIPEDRIVE_USER,
        http_auth_password: password,
      }),
    });
    if (res.status < 200 || res.status >= 300) {
      const text = await res.text();
      throw new Error(`Pipedrive webhook create failed (${String(res.status)}): ${text.slice(0, 300)}`);
    }
    const body = await res.json<{ data?: { id?: number | string } }>();
    const id = body.data?.id;
    if (id === undefined) throw new Error('Pipedrive: webhook response missing data.id');
    return {
      externalId: String(id),
      externalUri: `${base}/v1/webhooks/${String(id)}`,
      // Stored (encrypted) and replayed into verify() as the Basic-auth pair.
      signingKey: `${PIPEDRIVE_USER}:${password}`,
    };
  };
}

async function unregisterPipedrive(
  ctx: WebhookLifecycleContext<PipedriveAuth> & { externalId: string; externalUri: string | null },
): Promise<void> {
  const uri = ctx.externalUri ?? `${apiDomain(ctx)}/v1/webhooks/${ctx.externalId}`;
  const res = await ctx.fetch(uri, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${ctx.connection.accessToken}` },
  });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`Pipedrive webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

/** Verify Pipedrive's HTTP Basic auth on the delivery against the stored `user:pass`. */
function verifyPipedrive(ctx: WebhookVerifyContext): boolean {
  if (!ctx.signingKey) return false;
  const auth = ctx.headers.authorization;
  if (!auth?.startsWith('Basic ')) return false;
  let decoded: string;
  try {
    decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const a = Buffer.from(decoded, 'utf8');
  const b = Buffer.from(ctx.signingKey, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Fires when a new deal is added in Pipedrive.
 * Webhook variant — requires Pipedrive webhook configured on the user's account.
 */
export const dealAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'deal_added',
  displayName: 'Deal Added (Webhook)',
  type: 'webhook',
  register: makePipedriveRegister('deal'),
  unregister: unregisterPipedrive,
  verify: verifyPipedrive,
  sampleSchema: z.unknown(),
});

/**
 * Fires when a new person (contact) is added in Pipedrive.
 * Webhook variant.
 */
export const personAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'person_added',
  displayName: 'Person Added (Webhook)',
  type: 'webhook',
  register: makePipedriveRegister('person'),
  unregister: unregisterPipedrive,
  verify: verifyPipedrive,
  sampleSchema: z.unknown(),
});

// ─── Polling variants (no webhook setup required) ─────────────────────────

interface Connection { access_token: string }

type PipedriveItem = Record<string, unknown>;

export const newDeal = defineTrigger<z.ZodUnknown, Connection>({
  key: 'new_deal',
  displayName: 'New Deal (Polling)',
  type: 'polling',
  sampleSchema: z.unknown(),
  dedupeKey: (d) => String((d as PipedriveItem).id ?? JSON.stringify(d)),
  poll: async (ctx: PollContext<Connection>): Promise<PollResult<unknown>> => {
    const params = new URLSearchParams({ sort: 'add_time DESC', limit: '50', start: '0' });
    const res = await ctx.fetch(
      `https://api.pipedrive.com/v1/deals?${params.toString()}`,
      { headers: { Authorization: `Bearer ${ctx.connection.access_token}` } },
    );
    const body = await res.json<{ success: boolean; data: PipedriveItem[] | null }>();
    if (!body.success || !body.data) return { items: [], nextCursor: null };
    const filtered = ctx.cursor
      ? body.data.filter((d) => String(d.add_time ?? '') > ctx.cursor!)
      : body.data;
    const nextCursor = filtered.length > 0 ? String(filtered[0]!.add_time ?? '') : ctx.cursor;
    return { items: filtered, nextCursor: nextCursor ?? null };
  },
});

export const newPerson = defineTrigger<z.ZodUnknown, Connection>({
  key: 'new_person',
  displayName: 'New Person (Polling)',
  type: 'polling',
  sampleSchema: z.unknown(),
  dedupeKey: (p) => String((p as PipedriveItem).id ?? JSON.stringify(p)),
  poll: async (ctx: PollContext<Connection>): Promise<PollResult<unknown>> => {
    const params = new URLSearchParams({ sort: 'add_time DESC', limit: '50', start: '0' });
    const res = await ctx.fetch(
      `https://api.pipedrive.com/v1/persons?${params.toString()}`,
      { headers: { Authorization: `Bearer ${ctx.connection.access_token}` } },
    );
    const body = await res.json<{ success: boolean; data: PipedriveItem[] | null }>();
    if (!body.success || !body.data) return { items: [], nextCursor: null };
    const filtered = ctx.cursor
      ? body.data.filter((p) => String(p.add_time ?? '') > ctx.cursor!)
      : body.data;
    const nextCursor = filtered.length > 0 ? String(filtered[0]!.add_time ?? '') : ctx.cursor;
    return { items: filtered, nextCursor: nextCursor ?? null };
  },
});
