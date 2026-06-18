import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { assertOk, defineTrigger, getAccessToken, verifyStripeSignature } from '@ncb/sdk';
import type {
  LoadOptionsContext,
  OptionItem,
  PollContext,
  PollResult,
  TriggerSampleContext,
  WebhookLifecycleContext,
  WebhookRegistration,
  WebhookVerifyContext,
} from '@ncb/sdk';

// ─── Auth ─────────────────────────────────────────────────────────────────────

interface CalendlyAuth {
  accessToken: string;
  raw?: Record<string, unknown>;
}

function requireToken(connection: unknown): string {
  return getAccessToken(connection);
}

const CALENDLY_API = 'https://api.calendly.com';
const MANAGE_SCOPES = ['default'] as const;

// ─── Shared input: Event Type filter ─────────────────────────────────────────

const withEventTypeFilter = z.object({
  event_type_uri: z.string().optional().meta({
    title: 'Event Type',
    description: 'Only trigger for this event type. Leave empty for all types.',
  }),
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function resolveOrg(ctx: WebhookLifecycleContext<CalendlyAuth>): Promise<string> {
  const fromMeta = ctx.connectionMeta.organization;
  if (typeof fromMeta === 'string' && fromMeta) return fromMeta;
  const fromRaw = ctx.connection.raw?.organization;
  if (typeof fromRaw === 'string' && fromRaw) return fromRaw;
  const res = await ctx.fetch(`${CALENDLY_API}/users/me`, {
    headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` },
  });
  const body = await res.json<{ resource?: { current_organization?: string } }>();
  const org = body.resource?.current_organization;
  if (!org) throw new Error('Calendly: could not resolve current_organization');
  return org;
}

/**
 * Resolve the connected user's URI for a `user`-scoped webhook subscription.
 * Calendly's token response includes `owner` (the user URI); fall back to
 * /users/me. Used by the org→user scope fallback in makeRegister.
 */
async function resolveUser(ctx: WebhookLifecycleContext<CalendlyAuth>): Promise<string> {
  const fromMeta = ctx.connectionMeta.currentUser;
  if (typeof fromMeta === 'string' && fromMeta) return fromMeta;
  const fromRaw = ctx.connection.raw?.owner;
  if (typeof fromRaw === 'string' && fromRaw) return fromRaw;
  const res = await ctx.fetch(`${CALENDLY_API}/users/me`, {
    headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` },
  });
  const body = await res.json<{ resource?: { uri?: string } }>();
  const uri = body.resource?.uri;
  if (!uri) throw new Error('Calendly: could not resolve current user URI');
  return uri;
}

async function resolveOrgForSamples(
  ctx: TriggerSampleContext<CalendlyAuth>,
  auth: Record<string, string>,
): Promise<string | null> {
  const fromRaw = ctx.connection.raw?.organization;
  if (typeof fromRaw === 'string' && fromRaw) return fromRaw;
  // SafeFetch auto-throws on 401 — propagate so the test panel shows the real error
  const res = await ctx.fetch(`${CALENDLY_API}/users/me`, { headers: auth });
  if (res.status === 403)
    throw new Error(
      'Calendly API access denied. Your account may need a paid plan for API access.',
    );
  if (res.status < 200 || res.status >= 300) {
    const text = await res.text();
    throw new Error(`Calendly /users/me failed (${String(res.status)}): ${text.slice(0, 200)}`);
  }
  const body = await res.json<{ resource?: { current_organization?: string } }>();
  const org = body.resource?.current_organization ?? null;
  if (!org)
    throw new Error(
      'Calendly: current_organization not found. Reconnect your Calendly account to refresh the token.',
    );
  return org;
}

// ─── Webhook lifecycle ────────────────────────────────────────────────────────

function makeRegister(calendlyEvent: string) {
  return async (ctx: WebhookLifecycleContext<CalendlyAuth>): Promise<WebhookRegistration> => {
    const organization = await resolveOrg(ctx);
    const signingKey = randomBytes(32).toString('hex');
    // routing_form_submission.created only supports organization scope.
    const orgOnly = calendlyEvent === 'routing_form_submission.created';

    const create = (scope: 'organization' | 'user', user?: string) =>
      ctx.fetch(`${CALENDLY_API}/webhook_subscriptions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${getAccessToken(ctx.connection)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url: ctx.callbackUrl,
          events: [calendlyEvent],
          organization,
          scope,
          signing_key: signingKey,
          ...(user ? { user } : {}),
        }),
      });

    // Organization-scoped subscriptions require an Owner/Admin token. A regular
    // member gets 403 — fall back to a user-scoped subscription so the trigger
    // still works for non-admins instead of silently failing to register.
    let res = await create('organization');
    if (res.status === 403 && !orgOnly) {
      const user = await resolveUser(ctx);
      res = await create('user', user);
    }
    await assertOk(res, { provider: 'Calendly', action: 'create webhook subscription' });
    const body = await res.json<{ resource?: { uri?: string } }>();
    const uri = body.resource?.uri;
    if (!uri) throw new Error('Calendly: webhook subscription response missing resource.uri');
    return { externalId: uri, externalUri: uri, signingKey };
  };
}

async function unregister(
  ctx: WebhookLifecycleContext<CalendlyAuth> & { externalId: string; externalUri: string | null },
): Promise<void> {
  const uri = ctx.externalUri ?? ctx.externalId;
  const res = await ctx.fetch(uri, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` },
  });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`Calendly webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

/**
 * Verify Calendly's `Calendly-Webhook-Signature` header. Its grammar
 * (`t=<ts>,v1=<hmac>`) and signed payload (`${t}.${body}`, HMAC-SHA256) are
 * identical to Stripe's, so we reuse the SDK helper — which also enforces a
 * 300s timestamp tolerance (replay protection the hand-rolled version lacked).
 */
function verify(ctx: WebhookVerifyContext): boolean {
  if (!ctx.signingKey) return false;
  const header = ctx.headers['calendly-webhook-signature'];
  if (!header) return false;
  try {
    verifyStripeSignature({
      secret: ctx.signingKey,
      body: new TextDecoder().decode(ctx.rawBody),
      header,
      toleranceSeconds: 300,
    });
    return true;
  } catch {
    return false;
  }
}

// ─── Event Type dropdown ──────────────────────────────────────────────────────

async function loadEventTypeOptions(ctx: LoadOptionsContext<CalendlyAuth>): Promise<OptionItem[]> {
  const auth = { Authorization: `Bearer ${requireToken(ctx.connection)}` };
  const meRes = await ctx.fetch(`${CALENDLY_API}/users/me`, { headers: auth });
  if (meRes.status < 200 || meRes.status >= 300) return [];
  const me = await meRes.json<{ resource?: { uri?: string } }>();
  const userUri = me.resource?.uri;
  if (!userUri) return [];
  const res = await ctx.fetch(
    `${CALENDLY_API}/event_types?user=${encodeURIComponent(userUri)}&count=100`,
    { headers: auth },
  );
  if (res.status < 200 || res.status >= 300) return [];
  const body = await res.json<{
    collection?: { uri: string; name: string; active: boolean; duration: number }[];
  }>();
  return (body.collection ?? [])
    .filter((et) => et.active)
    .map((et) => ({ label: `${et.name} (${et.duration} min)`, value: et.uri }));
}

// ─── Event type filter (runtime) ─────────────────────────────────────────────

const makeFilter =
  () =>
  ({ payload, nodeInputs }: { payload: unknown; nodeInputs: Record<string, unknown> }): boolean => {
    const uri = nodeInputs.event_type_uri;
    if (!uri || typeof uri !== 'string') return true; // no filter configured → accept all

    // Calendly webhook payload shape:
    // { event: "invitee.created", payload: { scheduled_event: { event_type: "<uri>", ... } } }
    const p = payload as {
      payload?: {
        scheduled_event?: { event_type?: string };
        event_type?: string; // some older payload shapes put it directly on payload
      };
    } | null;

    const eventTypeInPayload =
      p?.payload?.scheduled_event?.event_type ?? p?.payload?.event_type; // current Calendly payload shape // fallback

    return eventTypeInPayload === uri;
  };

// ─── Sample fetching ──────────────────────────────────────────────────────────

/**
 * Return full raw invitee + scheduled_event data shaped like the real webhook
 * payload. The VariablePicker walks every field via flattenPaths — no need to
 * declare individual fields up front.
 */
function makeInviteeSamples(webhookEvent: string) {
  return async (ctx: TriggerSampleContext<CalendlyAuth>): Promise<unknown[]> => {
    const token = requireToken(ctx.connection);
    const auth = { Authorization: `Bearer ${token}` };
    const org = await resolveOrgForSamples(ctx, auth);
    if (!org)
      throw new Error(
        'Could not resolve your Calendly organization. Try reconnecting your Calendly account.',
      );

    const eventTypeUri = ctx.nodeInputs.event_type_uri as string | undefined;

    // NOTE: The Calendly /scheduled_events API does NOT support server-side
    // filtering by event_type. We fetch more events and filter client-side by
    // comparing ev.event_type (each event's type URI) to the configured URI.
    const params = new URLSearchParams({
      organization: org,
      count: '50', // fetch more so we have enough after client-side filter
      sort: 'start_time:desc',
    });
    if (webhookEvent === 'invitee.canceled') params.set('status', 'canceled');

    const evRes = await ctx.fetch(`${CALENDLY_API}/scheduled_events?${params.toString()}`, {
      headers: auth,
    });
    if (evRes.status < 200 || evRes.status >= 300) return [];
    const allEvents =
      (await evRes.json<{ collection?: Record<string, unknown>[] }>()).collection ?? [];

    // Filter by event type if one is configured
    const events = eventTypeUri
      ? allEvents.filter((ev) => {
          // Calendly event object: { event_type: "https://api.calendly.com/event_types/..." }
          const evTypeUri = ev.event_type as string | undefined;
          return evTypeUri === eventTypeUri;
        })
      : allEvents;

    if (eventTypeUri && events.length === 0) {
      throw new Error(
        'No recent events found for the selected Event Type. ' +
          'Try booking a test meeting in that calendar first, or select a different Event Type.',
      );
    }

    const samples: unknown[] = [];
    for (const ev of events) {
      if (samples.length >= 4) break;
      const invRes = await ctx.fetch(`${String(ev.uri)}/invitees?count=2`, { headers: auth });
      if (invRes.status < 200 || invRes.status >= 300) continue;
      const invitees =
        (await invRes.json<{ collection?: Record<string, unknown>[] }>()).collection ?? [];
      for (const inv of invitees) {
        // Shape matches the real Calendly webhook envelope exactly.
        // scheduled_event is embedded from the events fetch so all its
        // fields (start_time, end_time, event_type, location, name…) are
        // available in the variable picker.
        samples.push({
          event: webhookEvent,
          created_at: new Date().toISOString(),
          payload: {
            ...inv, // all invitee fields: email, name, status, cancel_url,
            // reschedule_url, timezone, questions_and_answers,
            // tracking, rescheduled, first_name, last_name, etc.
            scheduled_event: ev, // full event: start_time, end_time, event_type, location…
          },
        });
      }
    }
    return samples;
  };
}

// ─── Schema ───────────────────────────────────────────────────────────────────
//
// All webhook triggers use z.unknown() — the full Calendly payload passes
// through untouched and the VariablePicker walks every field automatically
// via flattenPaths(). No need to enumerate fields up front.

// ─── Triggers ─────────────────────────────────────────────────────────────────

/** Triggers when an invitee schedules an event. */
export const inviteeCreated = defineTrigger<z.ZodTypeAny, CalendlyAuth>({
  key: 'invitee_created',
  displayName: 'Invitee Created',
  description: 'Triggers when an invitee schedules an event.',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  inputs: withEventTypeFilter,
  loadOptions: { event_type_uri: loadEventTypeOptions },
  filter: makeFilter(),
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('invitee.created'),
  unregister,
  verify,
  fetchSamples: makeInviteeSamples('invitee.created'),
  sampleSchema: z.unknown(),
});

/** Triggers when an invitee cancels a scheduled event. */
export const inviteeCanceled = defineTrigger<z.ZodTypeAny, CalendlyAuth>({
  key: 'invitee_canceled',
  displayName: 'Invitee Canceled',
  description: 'Triggers when an invitee cancels a scheduled event.',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  inputs: withEventTypeFilter,
  loadOptions: { event_type_uri: loadEventTypeOptions },
  filter: makeFilter(),
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('invitee.canceled'),
  unregister,
  verify,
  fetchSamples: makeInviteeSamples('invitee.canceled'),
  sampleSchema: z.unknown(),
});

/** Triggers when an invitee is marked as a no-show. */
export const inviteeNoShow = defineTrigger<z.ZodTypeAny, CalendlyAuth>({
  key: 'invitee_no_show',
  displayName: 'Invitee No Show Created',
  description: 'Triggers when an invitee is marked as a no-show.',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  inputs: withEventTypeFilter,
  loadOptions: { event_type_uri: loadEventTypeOptions },
  filter: makeFilter(),
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('invitee_no_show.created'),
  unregister,
  verify,
  fetchSamples: makeInviteeSamples('invitee_no_show.created'),
  sampleSchema: z.unknown(),
});

/** Triggers when a routing form submission is created. Organization-scoped only,
 *  so the connected Calendly user must be an Owner/Admin. */
export const routingFormSubmissionCreated = defineTrigger<z.ZodTypeAny, CalendlyAuth>({
  key: 'routing_form_submission_created',
  displayName: 'Routing Form Submission Created',
  description:
    'Triggers when a routing form submission is created. Requires an Owner/Admin Calendly account (organization-scoped).',
  type: 'webhook',
  setupEventLabel: 'Trigger',
  manageScopes: [...MANAGE_SCOPES],
  register: makeRegister('routing_form_submission.created'),
  unregister,
  verify,
  sampleSchema: z.unknown(),
});

// Polling returns full scheduled event objects from the Calendly API.
// z.unknown() lets flattenPaths expose every field (uri, name, start_time,
// end_time, event_type, location, invitees_counter, …) in the variable picker.
const canceledEventSchema = z.unknown();

export const eventCanceled = defineTrigger<typeof canceledEventSchema, CalendlyAuth>({
  key: 'event_canceled',
  displayName: 'Event Canceled',
  description: 'Triggers when an event is canceled. Checks periodically.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: canceledEventSchema,
  dedupeKey: (ev) => (ev as { uri?: string }).uri ?? JSON.stringify(ev),
  poll: async (
    ctx: PollContext<CalendlyAuth>,
  ): Promise<PollResult<z.infer<typeof canceledEventSchema>>> => {
    const auth = { Authorization: `Bearer ${getAccessToken(ctx.connection)}` };

    const fromRaw = ctx.connection.raw?.organization;
    const org =
      typeof fromRaw === 'string' && fromRaw
        ? fromRaw
        : await ctx
            .fetch(`${CALENDLY_API}/users/me`, { headers: auth })
            .then((r) => r.json<{ resource?: { current_organization?: string } }>())
            .then((b) => b.resource?.current_organization ?? null);
    if (!org) return { items: [], nextCursor: null };

    const params = new URLSearchParams({
      organization: org,
      status: 'canceled',
      count: '50',
      sort: 'updated_at:asc',
    });
    if (ctx.cursor) params.set('page_token', ctx.cursor);

    const res = await ctx.fetch(`${CALENDLY_API}/scheduled_events?${params.toString()}`, {
      headers: auth,
    });
    const body = await res.json<{
      collection?: z.infer<typeof canceledEventSchema>[];
      pagination?: { next_page_token?: string };
    }>();

    return {
      items: body.collection ?? [],
      nextCursor: body.pagination?.next_page_token ?? null,
    };
  },
});
