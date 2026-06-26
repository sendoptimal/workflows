import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { defineTrigger, getAccessToken } from '@ncb/sdk';
import type {
  PollContext,
  PollResult,
  TriggerSampleContext,
  WebhookLifecycleContext,
  WebhookRegistration,
  WebhookVerifyContext,
} from '@ncb/sdk';

// ─── Pipedrive webhook lifecycle (the pack owns ALL provider specifics) ──────
// Pipedrive Webhooks v2 verify deliveries via HTTP Basic auth (there is NO
// officially-documented signature header). We generate a random password at
// register time, hand it to Pipedrive as `http_auth_password`, persist it as
// the WebhookRegistration.signingKey, and on each inbound delivery check that
// the `Authorization: Basic` header decodes to `<PIPEDRIVE_USER>:<signingKey>`.

interface PipedriveAuth {
  accessToken: string;
  raw?: Record<string, unknown>;
}

/** Constant Basic-auth user paired with the random per-subscription password. */
const PIPEDRIVE_USER = 'workflows';

const MANAGE_SCOPES = ['webhooks:full'] as const;

// Webhooks v2 supports these event objects (verified: pipedrive.readme.io
// guide-for-webhooks-v2). We expose the ones with a clear flow use-case.
type EventObject =
  | 'deal'
  | 'person'
  | 'organization'
  | 'activity'
  | 'note'
  | 'lead'
  | 'project'
  | 'product';
type EventAction = 'create' | 'change' | 'delete';

/** OAuth tokens carry the company's api domain in `api_domain`; fall back to the default host. */
function apiDomain(ctx: WebhookLifecycleContext<PipedriveAuth>): string {
  const d = ctx.connection.raw?.api_domain;
  return typeof d === 'string' && d ? d.replace(/\/$/, '') : 'https://api.pipedrive.com';
}

/** Same api_domain resolution for the (smaller) sample context. */
function apiDomainForSamples(ctx: TriggerSampleContext<PipedriveAuth>): string {
  const d = ctx.connection.raw?.api_domain;
  return typeof d === 'string' && d ? d.replace(/\/$/, '') : 'https://api.pipedrive.com';
}

function makeRegister(eventObject: EventObject, eventAction: EventAction) {
  return async (ctx: WebhookLifecycleContext<PipedriveAuth>): Promise<WebhookRegistration> => {
    // 32-byte hex password — handed to Pipedrive and persisted as the signingKey.
    const password = randomBytes(32).toString('hex');
    const base = apiDomain(ctx);
    const name = `workflows-${eventObject}-${eventAction}-${ctx.publicId.slice(0, 8)}`;
    const res = await ctx.fetch(`${base}/api/v1/webhooks`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${getAccessToken(ctx.connection)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name,
        subscription_url: ctx.callbackUrl,
        event_action: eventAction,
        event_object: eventObject,
        version: '2.0',
        http_auth_user: PIPEDRIVE_USER,
        http_auth_password: password,
      }),
    });
    if (res.status < 200 || res.status >= 300) {
      const text = await res.text();
      throw new Error(
        `Pipedrive webhook create failed (${String(res.status)}): ${text.slice(0, 300)}`,
      );
    }
    const body = await res.json<{ data?: { id?: number | string } }>();
    const id = body.data?.id;
    if (id === undefined) throw new Error('Pipedrive: webhook response missing data.id');
    return {
      externalId: String(id),
      externalUri: `${base}/api/v1/webhooks/${String(id)}`,
      // Persisted (encrypted) and replayed into verify() as the Basic-auth password.
      signingKey: password,
    };
  };
}

async function unregister(
  ctx: WebhookLifecycleContext<PipedriveAuth> & { externalId: string; externalUri: string | null },
): Promise<void> {
  const uri = ctx.externalUri ?? `${apiDomain(ctx)}/api/v1/webhooks/${ctx.externalId}`;
  const res = await ctx.fetch(uri, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` },
  });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`Pipedrive webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

/**
 * Verify Pipedrive's HTTP Basic auth on the delivery. Pipedrive sends
 * `Authorization: Basic base64(<PIPEDRIVE_USER>:<password>)`; we compare the
 * decoded password to the stored signingKey with a timing-safe compare.
 */
function verify(ctx: WebhookVerifyContext): boolean {
  if (!ctx.signingKey) return false;
  const auth = ctx.headers.authorization;
  if (!auth?.startsWith('Basic ')) return false;
  let decoded: string;
  try {
    decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
  } catch {
    return false;
  }
  // decoded === "user:password"; split on the FIRST colon (passwords are hex so colon-free).
  const sep = decoded.indexOf(':');
  if (sep === -1) return false;
  const password = decoded.slice(sep + 1);
  const a = Buffer.from(password, 'utf8');
  const b = Buffer.from(ctx.signingKey, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

// ─── Live samples ─────────────────────────────────────────────────────────────
// Pull the most recent few records of the relevant object and shape them like a
// Webhooks v2 delivery — `{ data, meta: { action, entity } }` — so the Test
// panel uses real data and the VariablePicker sees the same paths as live runs.

function makeSamples(eventObject: EventObject, eventAction: EventAction, listPath: string) {
  return async (ctx: TriggerSampleContext<PipedriveAuth>): Promise<unknown[]> => {
    const base = apiDomainForSamples(ctx);
    const res = await ctx.fetch(`${base}${listPath}`, {
      headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` },
    });
    if (res.status < 200 || res.status >= 300) return [];
    const body = await res.json<{ data?: Record<string, unknown>[] | null }>();
    const items = body.data ?? [];
    return items.slice(0, 3).map((item) => ({
      data: item,
      meta: { action: eventAction, entity: eventObject },
    }));
  };
}

// ─── Status-transition filters (deal won / lost) ──────────────────────────────
// Pipedrive emits a `change` event for every deal edit. These filters detect the
// status TRANSITION into won/lost (status === target AND previous status was not
// already the target) so we don't re-fire on unrelated edits of an already
// won/lost deal.

function makeStatusTransitionFilter(target: 'won' | 'lost') {
  return ({ payload }: { payload: unknown; nodeInputs: Record<string, unknown> }): boolean => {
    const p = payload as { data?: { status?: unknown }; previous?: { status?: unknown } } | null;
    return p?.data?.status === target && p?.previous?.status !== target;
  };
}

/**
 * Fires only when a deal's pipeline stage actually changed. Pipedrive emits a
 * `change` event for any deal edit, so we compare the new `stage_id` against the
 * `previous` block (present on updates) and drop edits that left the stage alone.
 */
function dealStageChangedFilter({ payload }: { payload: unknown }): boolean {
  const p = payload as { data?: { stage_id?: unknown }; previous?: { stage_id?: unknown } } | null;
  if (!p?.previous || p.data?.stage_id === undefined) return false;
  return p.data.stage_id !== p.previous.stage_id;
}

/**
 * Pipedrive retries a delivery up to 4 times (`meta.attempt` 1–4) until it gets a
 * 2xx, so collapse redeliveries of the same event to one run via the unique
 * `meta.id` on the v2 webhook envelope.
 */
function webhookDedupe(payload: unknown): string | null {
  const id = (payload as { meta?: { id?: unknown } } | null)?.meta?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
}

// ─── Webhook triggers ───────────────────────────────────────────────────────

/** Fires when a new deal is created in Pipedrive. */
export const dealAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'deal_added',
  displayName: 'New Deal',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('deal', 'create'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'deal',
    'create',
    '/api/v2/deals?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when a deal is updated in Pipedrive. */
export const dealUpdated = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'deal_updated',
  displayName: 'Deal Updated',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('deal', 'change'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'deal',
    'change',
    '/api/v2/deals?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/**
 * Fires when a deal transitions to "won". Subscribes to deal `change` events and
 * the `filter` only fires on the open→won transition (status now 'won', was not
 * 'won' before) so unrelated edits of an already-won deal don't re-trigger.
 */
export const dealWon = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'deal_won',
  displayName: 'Deal Won',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('deal', 'change'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  filter: makeStatusTransitionFilter('won'),
  fetchSamples: makeSamples(
    'deal',
    'change',
    '/api/v2/deals?limit=3&status=won&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/**
 * Fires when a deal transitions to "lost". Subscribes to deal `change` events and
 * the `filter` only fires on the transition into 'lost' (status now 'lost', was
 * not 'lost' before).
 */
export const dealLost = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'deal_lost',
  displayName: 'Deal Lost',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('deal', 'change'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  filter: makeStatusTransitionFilter('lost'),
  fetchSamples: makeSamples(
    'deal',
    'change',
    '/api/v2/deals?limit=3&status=lost&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when a new person (contact) is created in Pipedrive. */
export const personAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'person_added',
  displayName: 'New Person',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('person', 'create'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'person',
    'create',
    '/api/v2/persons?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when a person is updated in Pipedrive. */
export const personUpdated = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'person_updated',
  displayName: 'Person Updated',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('person', 'change'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'person',
    'change',
    '/api/v2/persons?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when a new organization is created in Pipedrive. */
export const organizationAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'organization_added',
  displayName: 'New Organization',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('organization', 'create'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'organization',
    'create',
    '/api/v2/organizations?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when a new activity is created in Pipedrive. */
export const activityAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'activity_added',
  displayName: 'New Activity',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('activity', 'create'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'activity',
    'create',
    '/api/v2/activities?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when a new note is created in Pipedrive. */
export const noteAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'note_added',
  displayName: 'New Note',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('note', 'create'),
  unregister,
  verify,
  // Notes are served from the v1 endpoint (no v2 list); shape stays identical.
  fetchSamples: makeSamples('note', 'create', '/api/v1/notes?limit=3&sort=update_time%20DESC'),
  sampleSchema: z.unknown(),
});

/** Fires when a deal is deleted in Pipedrive. */
export const dealDeleted = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'deal_deleted',
  displayName: 'Deal Deleted',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('deal', 'delete'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  // Delete payloads carry data:null; sample recent deals so the picker has fields.
  fetchSamples: makeSamples(
    'deal',
    'delete',
    '/api/v2/deals?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/**
 * Fires when a deal moves to a different pipeline stage. Subscribes to deal
 * `change` events; the filter keeps only deliveries where `stage_id` changed.
 */
export const dealStageChanged = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'deal_stage_changed',
  displayName: 'Updated Deal Stage',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('deal', 'change'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  filter: dealStageChangedFilter,
  fetchSamples: makeSamples(
    'deal',
    'change',
    '/api/v2/deals?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when an organization is updated in Pipedrive. */
export const organizationUpdated = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'organization_updated',
  displayName: 'Organization Updated',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('organization', 'change'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'organization',
    'change',
    '/api/v2/organizations?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when a person is deleted in Pipedrive. */
export const personDeleted = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'person_deleted',
  displayName: 'Person Deleted',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('person', 'delete'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'person',
    'delete',
    '/api/v2/persons?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when an activity is updated in Pipedrive. */
export const activityUpdated = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'activity_updated',
  displayName: 'Activity Updated',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('activity', 'change'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples(
    'activity',
    'change',
    '/api/v2/activities?limit=3&sort_by=update_time&sort_direction=desc',
  ),
  sampleSchema: z.unknown(),
});

/** Fires when a new lead is created in Pipedrive. */
export const leadAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'lead_added',
  displayName: 'New Lead',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('lead', 'create'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  // Leads list is served from v1 (no v2 list endpoint); envelope stays identical.
  fetchSamples: makeSamples('lead', 'create', '/api/v1/leads?limit=3'),
  sampleSchema: z.unknown(),
});

/** Fires when a lead is updated in Pipedrive. */
export const leadUpdated = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'lead_updated',
  displayName: 'Updated Lead',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('lead', 'change'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples('lead', 'change', '/api/v1/leads?limit=3'),
  sampleSchema: z.unknown(),
});

/** Fires when a new project is created in Pipedrive. */
export const projectAdded = defineTrigger<z.ZodTypeAny, PipedriveAuth>({
  key: 'project_added',
  displayName: 'New Project',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('project', 'create'),
  unregister,
  verify,
  dedupeKey: webhookDedupe,
  fetchSamples: makeSamples('project', 'create', '/api/v2/projects?limit=3'),
  sampleSchema: z.unknown(),
});

// ─── Polling variants (no webhook setup required) ─────────────────────────

interface Connection {
  access_token: string;
}

type PipedriveItem = Record<string, unknown>;

/** Coerce an unknown field to a comparable string (never "[object Object]"). */
function pdStr(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}
/** Stable dedupe id from a Pipedrive item — its numeric id, else a JSON fallback. */
function pdDedupe(item: unknown): string {
  const id = (item as PipedriveItem).id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : JSON.stringify(item);
}

export const newDeal = defineTrigger<z.ZodUnknown, Connection>({
  key: 'new_deal',
  displayName: 'New Deal (Polling)',
  type: 'polling',
  sampleSchema: z.unknown(),
  dedupeKey: (d) => pdDedupe(d),
  poll: async (ctx: PollContext<Connection>): Promise<PollResult<unknown>> => {
    const params = new URLSearchParams({ sort: 'add_time DESC', limit: '50', start: '0' });
    const res = await ctx.fetch(`https://api.pipedrive.com/v1/deals?${params.toString()}`, {
      headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` },
    });
    const body = await res.json<{ success: boolean; data: PipedriveItem[] | null }>();
    if (!body.success || !body.data) return { items: [], nextCursor: null };
    const filtered = ctx.cursor
      ? body.data.filter((d) => pdStr(d.add_time) > ctx.cursor!)
      : body.data;
    const nextCursor = filtered.length > 0 ? pdStr(filtered[0]!.add_time) : ctx.cursor;
    return { items: filtered, nextCursor: nextCursor ?? null };
  },
});

export const newPerson = defineTrigger<z.ZodUnknown, Connection>({
  key: 'new_person',
  displayName: 'New Person (Polling)',
  type: 'polling',
  sampleSchema: z.unknown(),
  dedupeKey: (p) => pdDedupe(p),
  poll: async (ctx: PollContext<Connection>): Promise<PollResult<unknown>> => {
    const params = new URLSearchParams({ sort: 'add_time DESC', limit: '50', start: '0' });
    const res = await ctx.fetch(`https://api.pipedrive.com/v1/persons?${params.toString()}`, {
      headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` },
    });
    const body = await res.json<{ success: boolean; data: PipedriveItem[] | null }>();
    if (!body.success || !body.data) return { items: [], nextCursor: null };
    const filtered = ctx.cursor
      ? body.data.filter((p) => pdStr(p.add_time) > ctx.cursor!)
      : body.data;
    const nextCursor = filtered.length > 0 ? pdStr(filtered[0]!.add_time) : ctx.cursor;
    return { items: filtered, nextCursor: nextCursor ?? null };
  },
});
