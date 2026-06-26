/**
 * Calendly actions. All requests go through `assertOk` so a Calendly error
 * (e.g. 403 on a free plan without API access) surfaces to the user as
 * Calendly's own message instead of a generic output-validation failure.
 */
import { z } from 'zod';
import { assertOk, defineUnit, getAccessToken } from '@ncb/sdk';
import type { SafeFetch, SafeFetchResponse } from '@ncb/sdk';

const BASE_URL = 'https://api.calendly.com';

function authHeaders(ctx: { connection: unknown }): Record<string, string> {
  return { Authorization: `Bearer ${getAccessToken(ctx.connection)}` };
}

/**
 * Read a response body without assuming its shape: parsed JSON when the body
 * is JSON, the raw string when it isn't, and `{ status }` for empty/204
 * responses (e.g. DELETE). Call only after `assertOk` (which consumes the body
 * itself on non-2xx), so this always sees an unread, successful response.
 */
async function readBody(res: SafeFetchResponse): Promise<unknown> {
  const text = await res.text();
  if (!text) return { status: res.status };
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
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
    return readBody(res);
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
    return readBody(res);
  },
});

/**
 * Create a one-off event type and return its single-use scheduling link.
 * Docs: https://developer.calendly.com/api-docs/v1yuxil3cpmxq-create-one-off-event-type
 * (POST /one_off_event_types → resource with a bookable `scheduling_url`).
 */
export const createOneOffMeetingLink = defineUnit({
  key: 'create_one_off_meeting_link',
  displayName: 'Create One-Off Meeting Link',
  description: 'Create a one-off event type and return a single-use scheduling link to share.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string().min(1).meta({
      title: 'Meeting Name',
      description: 'Title shown to the invitee.',
    }),
    duration: z.number().int().min(1).max(720).meta({
      title: 'Duration (minutes)',
      description: 'Length of the meeting, 1-720 minutes.',
    }),
    timezone: z.string().optional().meta({
      title: 'Time Zone',
      description: "IANA time zone (e.g. America/New_York). Defaults to the host's.",
    }),
    host: z.string().url().optional().meta({
      title: 'Host',
      description: 'Host user URI. Defaults to the connected Calendly user.',
    }),
    start_date: z.string().optional().meta({
      title: 'Available From',
      description: 'First bookable date, YYYY-MM-DD. Omit for the default window.',
    }),
    end_date: z.string().optional().meta({
      title: 'Available Until',
      description: 'Last bookable date, YYYY-MM-DD.',
    }),
    location: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Location',
      description: 'Optional Calendly location object (e.g. { "kind": "google_conference" }).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const host = ctx.inputs.host ?? (await currentUserUri(ctx));
    const body: Record<string, unknown> = {
      name: ctx.inputs.name,
      host,
      duration: ctx.inputs.duration,
    };
    if (ctx.inputs.timezone) body.timezone = ctx.inputs.timezone;
    if (ctx.inputs.start_date || ctx.inputs.end_date) {
      body.date_setting = {
        type: 'date_range',
        ...(ctx.inputs.start_date ? { start_date: ctx.inputs.start_date } : {}),
        ...(ctx.inputs.end_date ? { end_date: ctx.inputs.end_date } : {}),
      };
    }
    if (ctx.inputs.location) body.location = ctx.inputs.location;
    const res = await ctx.fetch(`${BASE_URL}/one_off_event_types`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await assertOk(res, { provider: 'Calendly', action: 'create one-off meeting link' });
    const json = await res.json<{ resource?: unknown }>();
    return json.resource ?? json;
  },
});

// ─── Scheduling: list available times + book a slot ────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * List bookable time slots for an event type within a date range.
 * Docs: https://developer.calendly.com/api-docs/6a1be82aef359-list-event-type-available-times
 * (GET /event_type_available_times). Calendly requires both times to be in the
 * future and the range to span at most 7 days, so we validate here to return a
 * clear message instead of Calendly's raw 400. Each slot carries a `start_time`
 * to feed straight into `create_event_invitee`.
 */
export const listEventTypeAvailableTimes = defineUnit({
  key: 'list_event_type_available_times',
  displayName: 'List Available Times',
  description: 'List bookable time slots for an event type within a date range (max 7 days).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    event_type: z.string().url().meta({
      title: 'Event Type',
      description: 'Event type URI (e.g. from List Event Types).',
    }),
    start_time: z.string().min(1).meta({
      title: 'Start Time',
      description:
        'Start of the window (ISO 8601, e.g. 2026-07-01T00:00:00Z). Must be in the future.',
    }),
    end_time: z.string().min(1).meta({
      title: 'End Time',
      description:
        'End of the window (ISO 8601). Must be after Start Time and within 7 days of it.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const start = Date.parse(ctx.inputs.start_time);
    const end = Date.parse(ctx.inputs.end_time);
    if (Number.isNaN(start) || Number.isNaN(end)) {
      throw new Error('Start Time and End Time must be valid ISO 8601 timestamps.');
    }
    if (end <= start) throw new Error('End Time must be after Start Time.');
    if (end - start > 7 * DAY_MS) {
      throw new Error('Calendly allows a maximum 7-day range; narrow Start/End Time.');
    }
    const params = new URLSearchParams({
      event_type: ctx.inputs.event_type,
      start_time: ctx.inputs.start_time,
      end_time: ctx.inputs.end_time,
    });
    return getJson(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/event_type_available_times?${params.toString()}`,
      'list event type available times',
    );
  },
});

/**
 * Book a slot directly by creating an invitee (Calendly Scheduling API).
 * Docs: https://developer.calendly.com/schedule-events-with-ai-agents
 * (POST /invitees). This is the gated Scheduling API — the connected account
 * must be on a paid plan with Scheduling API access, otherwise Calendly returns
 * a 403 that `assertOk` surfaces. `location`, `event_guests`, and
 * `questions_and_answers` are passed through as supplied so unverified field
 * shapes surface as Calendly's own error rather than a schema mismatch.
 */
export const createEventInvitee = defineUnit({
  key: 'create_event_invitee',
  displayName: 'Book Meeting (Create Event Invitee)',
  description:
    'Book a slot directly by scheduling an invitee onto an event type (requires Calendly Scheduling API access on a paid plan).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    event_type: z.string().url().meta({
      title: 'Event Type',
      description: 'Event type URI to book against.',
    }),
    start_time: z.string().min(1).meta({
      title: 'Start Time',
      description:
        "A slot's start_time from List Available Times (ISO 8601, UTC e.g. 2026-07-01T15:30:00Z).",
    }),
    name: z.string().min(1).meta({
      title: 'Invitee Name',
      description: 'Full name of the person being booked.',
    }),
    email: z.string().min(1).meta({
      title: 'Invitee Email',
      description: 'Email address of the invitee.',
    }),
    timezone: z.string().min(1).meta({
      title: 'Invitee Time Zone',
      description: 'IANA time zone for the invitee (e.g. America/New_York).',
    }),
    location: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Location',
      description:
        'Calendly location object — required only when the event type asks the invitee for it (e.g. { "kind": "ask_invitee", "location": "..." }).',
    }),
    event_guests: z.array(z.string()).optional().meta({
      title: 'Guest Emails',
      description: 'Additional guest email addresses to add to the event.',
    }),
    questions_and_answers: z.array(z.record(z.string(), z.unknown())).optional().meta({
      title: 'Questions & Answers',
      description:
        'Answers to the event type custom questions, e.g. [{ "question": "...", "answer": "..." }].',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const body: Record<string, unknown> = {
      event_type: ctx.inputs.event_type,
      start_time: ctx.inputs.start_time,
      invitee: {
        name: ctx.inputs.name,
        email: ctx.inputs.email,
        timezone: ctx.inputs.timezone,
      },
    };
    if (ctx.inputs.location) body.location = ctx.inputs.location;
    if (ctx.inputs.event_guests?.length) {
      body.event_guests = ctx.inputs.event_guests.map((email) => ({ email }));
    }
    if (ctx.inputs.questions_and_answers?.length) {
      body.questions_and_answers = ctx.inputs.questions_and_answers;
    }
    const res = await ctx.fetch(`${BASE_URL}/invitees`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    await assertOk(res, { provider: 'Calendly', action: 'book meeting (create event invitee)' });
    return readBody(res);
  },
});

/**
 * Find a user by exact URI, or search organization members by email.
 * There is no user-search endpoint, so email lookups page through
 * GET /organization_memberships and match client-side (per Calendly docs).
 */
export const findUser = defineUnit({
  key: 'find_user',
  displayName: 'Find User',
  description: 'Find a user by URI, or search your organization members by email.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    user_uri: z.string().url().optional().meta({
      title: 'User URI',
      description:
        'Fetch this exact user (e.g. https://api.calendly.com/users/XXXX). Takes precedence over email.',
    }),
    email: z.string().optional().meta({
      title: 'Email',
      description: 'Find an organization member with this email address.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    if (ctx.inputs.user_uri) {
      const json = await getJson<{ resource: unknown }>(
        ctx.fetch,
        authHeaders(ctx),
        ctx.inputs.user_uri,
        'get user',
      );
      return json.resource;
    }
    const email = ctx.inputs.email?.trim().toLowerCase();
    if (!email) throw new Error('Provide a User URI or an email to search for.');

    const me = await getJson<{ resource?: { current_organization?: string } }>(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/users/me`,
      'get current user',
    );
    const org = me.resource?.current_organization;
    if (!org) throw new Error('Calendly: could not resolve your organization.');

    let pageToken: string | undefined;
    // Cap pagination so a huge org can't loop forever.
    for (let i = 0; i < 50; i++) {
      const params = new URLSearchParams({ organization: org, count: '100' });
      if (pageToken) params.set('page_token', pageToken);
      const body = await getJson<{
        collection?: { user?: { email?: string } }[];
        pagination?: { next_page_token?: string };
      }>(
        ctx.fetch,
        authHeaders(ctx),
        `${BASE_URL}/organization_memberships?${params.toString()}`,
        'list organization memberships',
      );
      const match = (body.collection ?? []).find((m) => m.user?.email?.toLowerCase() === email);
      if (match) return match.user;
      pageToken = body.pagination?.next_page_token ?? undefined;
      if (!pageToken) break;
    }
    throw new Error(`No organization member found with email ${email}.`);
  },
});

// ─── Contacts ─────────────────────────────────────────────────────────────
//
// Contact fields are supplied as a raw JSON body so we don't hardcode field
// names we can't verify against Calendly's (JS-rendered) API reference. The
// resource path (/contacts) follows Calendly's standard REST convention; any
// wrong field surfaces as Calendly's own error via assertOk.

/** Resolve a contact URI (full URL) or bare UUID to a full API URL. */
function contactUrl(idOrUri: string): string {
  return idOrUri.startsWith('http') ? idOrUri : `${BASE_URL}/contacts/${idOrUri}`;
}

export const createContact = defineUnit({
  key: 'create_contact',
  displayName: 'Create Contact',
  description:
    'Create a Calendly contact. Provide the contact fields as JSON (e.g. email, name) per Calendly’s Contacts API.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    body: z.record(z.string(), z.unknown()).meta({
      title: 'Contact Fields',
      description:
        'JSON of contact fields, e.g. { "email": "ada@example.com", "name": "Ada Lovelace" }.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(`${BASE_URL}/contacts`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(ctx.inputs.body),
    });
    await assertOk(res, { provider: 'Calendly', action: 'create contact' });
    return readBody(res);
  },
});

export const updateContact = defineUnit({
  key: 'update_contact',
  displayName: 'Update Contact',
  description: 'Update a Calendly contact by URI or UUID. Provide changed fields as JSON.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    contact: z.string().min(1).meta({
      title: 'Contact',
      description: 'Contact URI (from a trigger) or its UUID.',
    }),
    body: z.record(z.string(), z.unknown()).meta({
      title: 'Fields to Update',
      description: 'JSON of the contact fields to change.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(contactUrl(ctx.inputs.contact), {
      method: 'PATCH',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(ctx.inputs.body),
    });
    await assertOk(res, { provider: 'Calendly', action: 'update contact' });
    return readBody(res);
  },
});

export const deleteContact = defineUnit({
  key: 'delete_contact',
  displayName: 'Delete Contact',
  description: 'Delete a Calendly contact by URI or UUID.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    contact: z.string().min(1).meta({
      title: 'Contact',
      description: 'Contact URI (from a trigger) or its UUID.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(contactUrl(ctx.inputs.contact), {
      method: 'DELETE',
      headers: authHeaders(ctx),
    });
    await assertOk(res, { provider: 'Calendly', action: 'delete contact' });
    return readBody(res);
  },
});

export const findContact = defineUnit({
  key: 'find_contact',
  displayName: 'Find Contact',
  description: 'Fetch a single Calendly contact by URI or UUID.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    contact: z.string().min(1).meta({
      title: 'Contact',
      description: 'Contact URI (from a trigger) or its UUID.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(contactUrl(ctx.inputs.contact), { headers: authHeaders(ctx) });
    await assertOk(res, { provider: 'Calendly', action: 'find contact' });
    const body = (await readBody(res)) as { resource?: unknown };
    return body.resource ?? body;
  },
});

export const listContacts = defineUnit({
  key: 'list_contacts',
  displayName: 'List Contacts',
  description: 'List contacts in your organization. Optionally filter by email.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    email: z.string().optional().meta({
      title: 'Email',
      description: 'Filter to contacts with this email.',
    }),
    count: z.number().int().min(1).max(100).default(20).meta({
      title: 'Max Results',
      description: 'Maximum number of contacts to return (1-100).',
    }),
    page_token: z.string().optional().meta({
      title: 'Page Token',
      description: 'Cursor from a previous response’s pagination.next_page_token.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const me = await getJson<{ resource?: { current_organization?: string } }>(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/users/me`,
      'get current user',
    );
    const org = me.resource?.current_organization;
    if (!org) throw new Error('Calendly: could not resolve your organization.');
    const params = new URLSearchParams({ organization: org, count: String(ctx.inputs.count) });
    if (ctx.inputs.email) params.set('email', ctx.inputs.email);
    if (ctx.inputs.page_token) params.set('page_token', ctx.inputs.page_token);
    const res = await ctx.fetch(`${BASE_URL}/contacts?${params.toString()}`, {
      headers: authHeaders(ctx),
    });
    await assertOk(res, { provider: 'Calendly', action: 'list contacts' });
    return readBody(res);
  },
});

// ─── Generic escape hatch ───────────────────────────────────────────────────

export const sendApiRequest = defineUnit({
  key: 'send_api_request',
  displayName: 'Send API Request',
  description:
    'Make a raw authenticated request to any Calendly API endpoint — for advanced use and anything not covered by a dedicated action.',
  category: 'developer',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']).default('GET').meta({
      title: 'Method',
    }),
    path: z.string().min(1).meta({
      title: 'Path or URL',
      description: 'e.g. /contacts, or a full https://api.calendly.com/... URL.',
    }),
    query: z.record(z.string(), z.string()).optional().meta({
      title: 'Query Parameters',
      description: 'Key/value pairs appended to the URL.',
    }),
    body: z.record(z.string(), z.unknown()).optional().meta({
      title: 'JSON Body',
      description: 'Request body for POST/PATCH/PUT. Ignored for GET and DELETE.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const raw = ctx.inputs.path.startsWith('http')
      ? ctx.inputs.path
      : `${BASE_URL}/${ctx.inputs.path.replace(/^\/+/, '')}`;
    const url = new URL(raw);
    if (ctx.inputs.query)
      for (const [k, v] of Object.entries(ctx.inputs.query)) url.searchParams.set(k, v);
    const { method } = ctx.inputs;
    const sendBody = method !== 'GET' && method !== 'DELETE' && ctx.inputs.body !== undefined;
    const res = await ctx.fetch(url.toString(), {
      method,
      headers: {
        ...authHeaders(ctx),
        ...(sendBody ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(sendBody ? { body: JSON.stringify(ctx.inputs.body) } : {}),
    });
    await assertOk(res, { provider: 'Calendly', action: `${method} ${ctx.inputs.path}` });
    return readBody(res);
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
  createOneOffMeetingLink,
  listEventTypeAvailableTimes,
  createEventInvitee,
  findUser,
  createContact,
  updateContact,
  deleteContact,
  findContact,
  listContacts,
  sendApiRequest,
] as const;
