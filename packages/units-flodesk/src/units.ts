/**
 * Flodesk actions & searches. All requests go to the Flodesk REST API
 * (https://developers.flodesk.com/), base URL https://api.flodesk.com/v1, with
 * the connection's API key sent via Basic auth (key as username, empty
 * password). Errors are routed through `assertOk` so Flodesk's own message
 * surfaces to the user; responses are read with `readBody` (JSON, raw text, or
 * `{ status }` for empty/204) rather than a blind `res.json()`.
 */
import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { assertOk, defineUnit, requireConnectionField } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem, SafeFetch, SafeFetchResponse } from '@ncb/sdk';

const BASE_URL = 'https://api.flodesk.com/v1';

/** Basic-auth header: base64("<API_KEY>:"). */
function authHeaders(ctx: { connection: unknown }): Record<string, string> {
  const key = requireConnectionField(ctx.connection, 'apiKey', 'Flodesk API key');
  return { Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` };
}

function jsonHeaders(ctx: { connection: unknown }): Record<string, string> {
  return { ...authHeaders(ctx), 'Content-Type': 'application/json' };
}

/**
 * Read a response body without assuming its shape: parsed JSON when the body is
 * JSON, raw text when it isn't, and `{ status }` for empty/204 responses. Call
 * only after `assertOk` (which consumes the body itself on non-2xx).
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
  await assertOk(res, { provider: 'Flodesk', action });
  return res.json<T>();
}

/** Flodesk list endpoints return either a bare array or `{ data: [...] }`. */
function listOf<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  const data = (body as { data?: unknown })?.data;
  return Array.isArray(data) ? (data as T[]) : [];
}

// ─── loadOptions dropdowns ───────────────────────────────────────────────────

async function loadSegments(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  try {
    const body = await getJson<unknown>(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/segments?per_page=100`,
      'list segments',
    );
    return listOf<{ id?: string; name?: string }>(body)
      .filter((s) => s.id)
      .map((s) => ({ label: s.name ?? s.id!, value: s.id! }));
  } catch {
    return [];
  }
}

async function loadWorkflows(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  try {
    const body = await getJson<unknown>(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/workflows?per_page=100`,
      'list workflows',
    );
    return listOf<{ id?: string; name?: string }>(body)
      .filter((w) => w.id)
      .map((w) => ({ label: w.name ?? w.id!, value: w.id! }));
  } catch {
    return [];
  }
}

// ─── Subscribers ─────────────────────────────────────────────────────────────

export const createOrUpdateSubscriber = defineUnit({
  key: 'create_or_update_subscriber',
  displayName: 'Create or Update Subscriber',
  description:
    'Create a subscriber, or update them if the email already exists (upsert via POST /subscribers).',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    email: z.email().meta({ title: 'Email', description: "The subscriber's email." }),
    first_name: z.string().optional().meta({ title: 'First Name' }),
    last_name: z.string().optional().meta({ title: 'Last Name' }),
    segment_ids: z.array(z.string()).optional().meta({
      title: 'Segments',
      description: 'Segments to add the subscriber to.',
    }),
    custom_fields: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Custom Fields',
      description: 'Key/value pairs matching your Flodesk custom field keys.',
    }),
    double_optin: z.boolean().optional().meta({
      title: 'Double Opt-In',
      description: 'Send a confirmation email before activating the subscriber.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const body: Record<string, unknown> = { email: ctx.inputs.email };
    if (ctx.inputs.first_name) body.first_name = ctx.inputs.first_name;
    if (ctx.inputs.last_name) body.last_name = ctx.inputs.last_name;
    if (ctx.inputs.segment_ids?.length) body.segment_ids = ctx.inputs.segment_ids;
    if (ctx.inputs.custom_fields) body.custom_fields = ctx.inputs.custom_fields;
    if (ctx.inputs.double_optin !== undefined) body.double_optin = ctx.inputs.double_optin;
    const res = await ctx.fetch(`${BASE_URL}/subscribers`, {
      method: 'POST',
      headers: jsonHeaders(ctx),
      body: JSON.stringify(body),
    });
    await assertOk(res, { provider: 'Flodesk', action: 'create or update subscriber' });
    return readBody(res);
  },
  loadOptions: { segment_ids: loadSegments },
});

export const findSubscriber = defineUnit({
  key: 'find_subscriber',
  displayName: 'Find Subscriber by Email',
  description: 'Look up a subscriber by email address (or subscriber ID).',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    subscriber: z.string().min(1).meta({
      title: 'Email or ID',
      description: 'The subscriber email address or Flodesk subscriber ID.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${BASE_URL}/subscribers/${encodeURIComponent(ctx.inputs.subscriber)}`,
      { headers: authHeaders(ctx) },
    );
    await assertOk(res, { provider: 'Flodesk', action: 'find subscriber' });
    return readBody(res);
  },
});

export const unsubscribeSubscriber = defineUnit({
  key: 'unsubscribe_subscriber',
  displayName: 'Unsubscribe Subscriber',
  description: 'Opt a subscriber out of all email (POST /subscribers/{id}/unsubscribe).',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    subscriber: z.string().min(1).meta({
      title: 'Email or ID',
      description: 'The subscriber email address or Flodesk subscriber ID.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${BASE_URL}/subscribers/${encodeURIComponent(ctx.inputs.subscriber)}/unsubscribe`,
      { method: 'POST', headers: authHeaders(ctx) },
    );
    await assertOk(res, { provider: 'Flodesk', action: 'unsubscribe subscriber' });
    return readBody(res);
  },
});

// ─── Segments ────────────────────────────────────────────────────────────────

export const addSubscriberToSegments = defineUnit({
  key: 'add_subscriber_to_segments',
  displayName: 'Add Subscriber to Segments',
  description: 'Add an existing subscriber to one or more segments.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    subscriber: z.string().min(1).meta({
      title: 'Email or ID',
      description: 'The subscriber email address or Flodesk subscriber ID.',
    }),
    segment_ids: z.array(z.string()).min(1).meta({
      title: 'Segments',
      description: 'Segments to add the subscriber to.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${BASE_URL}/subscribers/${encodeURIComponent(ctx.inputs.subscriber)}/segments`,
      {
        method: 'POST',
        headers: jsonHeaders(ctx),
        body: JSON.stringify({ segment_ids: ctx.inputs.segment_ids }),
      },
    );
    await assertOk(res, { provider: 'Flodesk', action: 'add subscriber to segments' });
    return readBody(res);
  },
  loadOptions: { segment_ids: loadSegments },
});

export const removeSubscriberFromSegments = defineUnit({
  key: 'remove_subscriber_from_segments',
  displayName: 'Remove Subscriber from Segments',
  description: 'Remove an existing subscriber from one or more segments.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    subscriber: z.string().min(1).meta({
      title: 'Email or ID',
      description: 'The subscriber email address or Flodesk subscriber ID.',
    }),
    segment_ids: z.array(z.string()).min(1).meta({
      title: 'Segments',
      description: 'Segments to remove the subscriber from.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${BASE_URL}/subscribers/${encodeURIComponent(ctx.inputs.subscriber)}/segments`,
      {
        method: 'DELETE',
        headers: jsonHeaders(ctx),
        body: JSON.stringify({ segment_ids: ctx.inputs.segment_ids }),
      },
    );
    await assertOk(res, { provider: 'Flodesk', action: 'remove subscriber from segments' });
    return readBody(res);
  },
  loadOptions: { segment_ids: loadSegments },
});

// ─── Workflows ───────────────────────────────────────────────────────────────
//
// Path POST /v1/workflows/{id}/subscribers is documented; the body isn't, so we
// send `subscriber_ids` (Flodesk's own array-of-ids naming, as in the subscriber
// & segment endpoints). If a future doc differs, `send_api_request` is the
// escape hatch.

export const addSubscriberToWorkflow = defineUnit({
  key: 'add_subscriber_to_workflow',
  displayName: 'Add Subscriber to Workflow',
  description: 'Enroll one or more subscribers in a workflow.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    workflow_id: z.string().min(1).meta({ title: 'Workflow' }),
    subscriber_ids: z.array(z.string()).min(1).meta({
      title: 'Subscriber IDs',
      description: 'Flodesk subscriber IDs to enroll.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${BASE_URL}/workflows/${encodeURIComponent(ctx.inputs.workflow_id)}/subscribers`,
      {
        method: 'POST',
        headers: jsonHeaders(ctx),
        body: JSON.stringify({ subscriber_ids: ctx.inputs.subscriber_ids }),
      },
    );
    await assertOk(res, { provider: 'Flodesk', action: 'add subscriber to workflow' });
    return readBody(res);
  },
  loadOptions: { workflow_id: loadWorkflows },
});

export const removeSubscriberFromWorkflow = defineUnit({
  key: 'remove_subscriber_from_workflow',
  displayName: 'Remove Subscriber from Workflow',
  description: 'Unenroll a subscriber from a workflow.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    workflow_id: z.string().min(1).meta({ title: 'Workflow' }),
    subscriber: z.string().min(1).meta({
      title: 'Email or ID',
      description: 'The subscriber email address or Flodesk subscriber ID.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${BASE_URL}/workflows/${encodeURIComponent(ctx.inputs.workflow_id)}/subscribers/${encodeURIComponent(ctx.inputs.subscriber)}`,
      { method: 'DELETE', headers: authHeaders(ctx) },
    );
    await assertOk(res, { provider: 'Flodesk', action: 'remove subscriber from workflow' });
    return readBody(res);
  },
  loadOptions: { workflow_id: loadWorkflows },
});

// ─── List helpers ────────────────────────────────────────────────────────────

export const listSegments = defineUnit({
  key: 'list_segments',
  displayName: 'List Segments',
  description: 'List the segments in your Flodesk account.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    per_page: z.number().int().min(1).max(100).default(50).meta({ title: 'Max Results' }),
    page: z.number().int().min(1).optional().meta({ title: 'Page' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({ per_page: String(ctx.inputs.per_page) });
    if (ctx.inputs.page) params.set('page', String(ctx.inputs.page));
    return getJson(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/segments?${params.toString()}`,
      'list segments',
    );
  },
});

export const listSubscribers = defineUnit({
  key: 'list_subscribers',
  displayName: 'List Subscribers',
  description: 'List subscribers, optionally filtered by segment or status.',
  category: 'data',
  version: 1,
  auth: { type: 'apiKey', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    segment_id: z
      .string()
      .optional()
      .meta({ title: 'Segment', description: 'Filter to this segment.' }),
    status: z.enum(['active', 'unsubscribed', 'bounced', 'unconfirmed']).optional().meta({
      title: 'Status',
    }),
    per_page: z.number().int().min(1).max(100).default(20).meta({ title: 'Max Results' }),
    page: z.number().int().min(1).optional().meta({ title: 'Page' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({ per_page: String(ctx.inputs.per_page) });
    if (ctx.inputs.segment_id) params.set('segment_id', ctx.inputs.segment_id);
    if (ctx.inputs.status) params.set('status', ctx.inputs.status);
    if (ctx.inputs.page) params.set('page', String(ctx.inputs.page));
    return getJson(
      ctx.fetch,
      authHeaders(ctx),
      `${BASE_URL}/subscribers?${params.toString()}`,
      'list subscribers',
    );
  },
  loadOptions: { segment_id: loadSegments },
});

// ─── Generic escape hatch ────────────────────────────────────────────────────

export const sendApiRequest = defineUnit({
  key: 'send_api_request',
  displayName: 'Send API Request',
  description:
    'Make a raw authenticated request to any Flodesk API endpoint — for advanced use and anything not covered by a dedicated action.',
  category: 'developer',
  version: 1,
  auth: { type: 'apiKey', required: true },
  inputs: z.object({
    method: z
      .enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
      .default('GET')
      .meta({ title: 'Method' }),
    path: z.string().min(1).meta({
      title: 'Path or URL',
      description: 'e.g. /subscribers, or a full https://api.flodesk.com/v1/... URL.',
    }),
    query: z.record(z.string(), z.string()).optional().meta({ title: 'Query Parameters' }),
    body: z.record(z.string(), z.unknown()).optional().meta({
      title: 'JSON Body',
      description: 'Request body for POST/PUT/PATCH. Ignored for GET and DELETE.',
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
      headers: sendBody ? jsonHeaders(ctx) : authHeaders(ctx),
      ...(sendBody ? { body: JSON.stringify(ctx.inputs.body) } : {}),
    });
    await assertOk(res, { provider: 'Flodesk', action: `${method} ${ctx.inputs.path}` });
    return readBody(res);
  },
});

export const flodeskUnits = [
  createOrUpdateSubscriber,
  findSubscriber,
  unsubscribeSubscriber,
  addSubscriberToSegments,
  removeSubscriberFromSegments,
  addSubscriberToWorkflow,
  removeSubscriberFromWorkflow,
  listSegments,
  listSubscribers,
  sendApiRequest,
] as const;
