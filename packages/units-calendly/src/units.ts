/**
 * Calendly actions. All requests go through `assertOk` so a Calendly error
 * (e.g. 403 on a free plan without API access) surfaces to the user as
 * Calendly's own message instead of a generic output-validation failure.
 */
import { z } from 'zod';
import { assertOk, defineUnit, getAccessToken } from '@ncb/sdk';
import type { SafeFetch } from '@ncb/sdk';

const BASE_URL = 'https://api.calendly.com';

function authHeaders(ctx: { connection: unknown }): Record<string, string> {
  return { Authorization: `Bearer ${getAccessToken(ctx.connection)}` };
}

async function getJson<T>(
  fetch: SafeFetch,
  headers: Record<string, string>,
  url: string,
  action: string,
): Promise<T> {
  const res = await fetch(url, { headers });
  await assertOk(res, { provider: 'Calendly', action });
  return res.json<T>();
}

/** Resolve the connected user's URI (needed to scope event-type/event listings). */
async function currentUserUri(ctx: { connection: unknown; fetch: SafeFetch }): Promise<string> {
  const me = await getJson<{ resource?: { uri?: string } }>(
    ctx.fetch,
    authHeaders(ctx),
    `${BASE_URL}/users/me`,
    'get current user',
  );
  const uri = me.resource?.uri;
  if (!uri) throw new Error('Calendly: could not resolve the current user.');
  return uri;
}

export const getCurrentUser = defineUnit({
  key: 'get_current_user',
  displayName: 'Get Current User',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({}),
  outputs: z.unknown(),
  run: async (ctx) => {
    const json = await getJson<{ resource: unknown }>(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/users/me`,
      'get current user',
    );
    return json.resource;
  },
});

export const listEventTypes = defineUnit({
  key: 'list_event_types',
  displayName: 'List Event Types',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    count: z.number().int().min(1).max(100).default(20).meta({
      title: 'Max Results',
      description: 'Maximum number of event types to return (1-100).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const userUri = await currentUserUri(ctx);
    return getJson(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/event_types?user=${encodeURIComponent(userUri)}&count=${ctx.inputs.count}`,
      'list event types',
    );
  },
});

export const listEvents = defineUnit({
  key: 'list_events',
  displayName: 'List Events',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    count: z.number().int().min(1).max(100).default(20).meta({
      title: 'Max Results',
      description: 'Maximum number of events to return (1-100).',
    }),
    status: z.enum(['active', 'canceled']).default('active').meta({
      title: 'Status',
      description: 'Only return events with this status.',
    }),
    min_start_time: z.string().optional().meta({
      title: 'Start After',
      description:
        'Only include events starting on or after this time (ISO 8601, e.g. 2026-06-19T00:00:00Z).',
    }),
    max_start_time: z.string().optional().meta({
      title: 'Start Before',
      description:
        'Only include events starting on or before this time (ISO 8601, e.g. 2026-06-30T00:00:00Z).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const userUri = await currentUserUri(ctx);
    const params = new URLSearchParams({
      user: userUri,
      count: String(ctx.inputs.count),
      status: ctx.inputs.status,
    });
    if (ctx.inputs.min_start_time) params.set('min_start_time', ctx.inputs.min_start_time);
    if (ctx.inputs.max_start_time) params.set('max_start_time', ctx.inputs.max_start_time);
    return getJson(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/scheduled_events?${params.toString()}`,
      'list events',
    );
  },
});

export const getEvent = defineUnit({
  key: 'get_event',
  displayName: 'Get Event',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    event_uri: z.string().url().meta({
      title: 'Event',
      description: 'The full Calendly event URL, usually passed in from a trigger.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const json = await getJson<{ resource: unknown }>(
      ctx.fetch,
      authHeaders(ctx),
      ctx.inputs.event_uri,
      'get event',
    );
    return json.resource;
  },
});

export const listInvitees = defineUnit({
  key: 'list_invitees',
  displayName: 'List Invitees',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    event_uri: z.string().url().meta({
      title: 'Event',
      description: 'The full Calendly scheduled event URL, usually passed in from a trigger.',
    }),
    count: z.number().int().min(1).max(100).default(20).meta({
      title: 'Max Results',
      description: 'Maximum number of invitees to return (1-100).',
    }),
    status: z.enum(['active', 'canceled']).optional().meta({
      title: 'Status',
      description: 'Only return invitees with this status. Leave empty for all.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({ count: String(ctx.inputs.count) });
    if (ctx.inputs.status) params.set('status', ctx.inputs.status);
    return getJson(
      ctx.fetch,
      authHeaders(ctx),
      `${ctx.inputs.event_uri}/invitees?${params.toString()}`,
      'list invitees',
    );
  },
});

// ─── Write actions ────────────────────────────────────────────────────────

export const cancelEvent = defineUnit({
  key: 'cancel_event',
  displayName: 'Cancel Event',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    event_uri: z.string().url().meta({
      title: 'Event',
      description: 'The full Calendly scheduled event URL, usually passed in from a trigger.',
    }),
    reason: z.string().optional().meta({
      title: 'Cancellation Reason',
      description: 'Optional reason shown to the invitee when the event is canceled.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.reason) body.reason = ctx.inputs.reason;
    const res = await ctx.fetch(`${ctx.inputs.event_uri}/cancellation`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await assertOk(res, { provider: 'Calendly', action: 'cancel event' });
    return res.json();
  },
});

export const markInviteeNoShow = defineUnit({
  key: 'mark_invitee_no_show',
  displayName: 'Mark Invitee as No-Show',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    invitee_uri: z.string().url().meta({
      title: 'Invitee',
      description: 'The full Calendly invitee URL, usually passed in from a trigger.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(`${BASE_URL}/invitee_no_shows`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ invitee: ctx.inputs.invitee_uri }),
    });
    await assertOk(res, { provider: 'Calendly', action: 'mark invitee as no-show' });
    return res.json();
  },
});

export const calendlyUnits = [
  getCurrentUser,
  listEventTypes,
  listEvents,
  getEvent,
  listInvitees,
  cancelEvent,
  markInviteeNoShow,
] as const;
