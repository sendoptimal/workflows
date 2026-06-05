import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

const BASE_URL = 'https://api.calendly.com';

function authHeaders(ctx: { connection: unknown }): Record<string, string> {
  return { Authorization: `Bearer ${(ctx.connection as { access_token: string }).access_token}` };
}

/**
 * Get the authenticated user's profile.
 */
export const getCurrentUser = defineUnit({
  key: 'get_current_user',
  displayName: 'Get Current User',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({}),
  outputs: z.object({
    uri: z.string(),
    name: z.string(),
    email: z.string(),
    scheduling_url: z.string(),
    timezone: z.string(),
    avatar_url: z.string().nullable(),
    created_at: z.string(),
  }),
  run: async (ctx) => {
    const res = await ctx.fetch(`${BASE_URL}/users/me`, {
      headers: authHeaders(ctx),
    });
    const json = await res.json<{ resource: Record<string, unknown> }>();
    return json.resource as never;
  },
});

/**
 * List event types for the authenticated user.
 */
export const listEventTypes = defineUnit({
  key: 'list_event_types',
  displayName: 'List Event Types',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    count: z.number().int().min(1).max(100).default(20),
  }),
  outputs: z.object({
    collection: z.array(z.object({
      uri: z.string(),
      name: z.string(),
      active: z.boolean(),
      slug: z.string().optional(),
      scheduling_url: z.string(),
      duration: z.number(),
      type: z.string(),
    })),
  }),
  run: async (ctx) => {
    const headers = authHeaders(ctx);
    // First get user URI
    const me = await ctx.fetch(`${BASE_URL}/users/me`, { headers });
    const user = await me.json<{ resource: { uri: string } }>();

    const res = await ctx.fetch(
      `${BASE_URL}/event_types?user=${encodeURIComponent(user.resource.uri)}&count=${ctx.inputs.count}`,
      { headers },
    );
    const json = await res.json<{ collection: unknown[] }>();
    return json as never;
  },
});

/**
 * List scheduled events (upcoming or past).
 */
export const listEvents = defineUnit({
  key: 'list_events',
  displayName: 'List Events',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    count: z.number().int().min(1).max(100).default(20),
    status: z.enum(['active', 'canceled']).default('active'),
    min_start_time: z.string().optional().describe('ISO 8601 start time filter'),
    max_start_time: z.string().optional().describe('ISO 8601 end time filter'),
  }),
  outputs: z.object({
    collection: z.array(z.object({
      uri: z.string(),
      name: z.string(),
      status: z.string(),
      start_time: z.string(),
      end_time: z.string(),
      event_type: z.string(),
      location: z.object({ type: z.string(), location: z.string().optional() }).optional(),
      created_at: z.string(),
      updated_at: z.string(),
    })),
  }),
  run: async (ctx) => {
    const headers = authHeaders(ctx);
    const me = await ctx.fetch(`${BASE_URL}/users/me`, { headers });
    const user = await me.json<{ resource: { uri: string } }>();

    const params = new URLSearchParams({
      user: user.resource.uri,
      count: String(ctx.inputs.count),
      status: ctx.inputs.status,
    });
    if (ctx.inputs.min_start_time) params.set('min_start_time', ctx.inputs.min_start_time);
    if (ctx.inputs.max_start_time) params.set('max_start_time', ctx.inputs.max_start_time);

    const res = await ctx.fetch(`${BASE_URL}/scheduled_events?${params.toString()}`, { headers });
    const json = await res.json<{ collection: unknown[] }>();
    return json as never;
  },
});

/**
 * Get a specific scheduled event by URI.
 */
export const getEvent = defineUnit({
  key: 'get_event',
  displayName: 'Get Event',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    event_uri: z.string().url().describe('Full Calendly event URI'),
  }),
  outputs: z.object({
    uri: z.string(),
    name: z.string(),
    status: z.string(),
    start_time: z.string(),
    end_time: z.string(),
    event_type: z.string(),
    location: z.object({ type: z.string(), location: z.string().optional() }).optional(),
    invitees_counter: z.object({ total: z.number(), active: z.number(), limit: z.number() }),
    created_at: z.string(),
    updated_at: z.string(),
  }),
  run: async (ctx) => {
    const res = await ctx.fetch(ctx.inputs.event_uri, {
      headers: authHeaders(ctx),
    });
    const json = await res.json<{ resource: Record<string, unknown> }>();
    return json.resource as never;
  },
});
