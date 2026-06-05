import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

const BASE_URL = 'https://api.pipedrive.com/v1';

function authHeaders(ctx: { connection: unknown }): Record<string, string> {
  return { Authorization: `Bearer ${(ctx.connection as { access_token: string }).access_token}` };
}

// ─── Deals ───────────────────────────────────────────────────────────────────

export const createDeal = defineUnit({
  key: 'create_deal',
  displayName: 'Create Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    title: z.string(),
    value: z.number().optional().describe('Deal monetary value'),
    currency: z.string().default('USD'),
    person_id: z.number().optional(),
    org_id: z.number().optional(),
    stage_id: z.number().optional(),
    pipeline_id: z.number().optional(),
  }),
  outputs: z.object({
    success: z.boolean(),
    data: z.object({
      id: z.number(),
      title: z.string(),
      value: z.number(),
      currency: z.string(),
      status: z.string(),
      stage_id: z.number(),
      pipeline_id: z.number(),
      add_time: z.string(),
      update_time: z.string(),
    }),
  }),
  run: async (ctx) => {
    const body: Record<string, unknown> = { title: ctx.inputs.title, currency: ctx.inputs.currency };
    if (ctx.inputs.value !== undefined) body.value = ctx.inputs.value;
    if (ctx.inputs.person_id !== undefined) body.person_id = ctx.inputs.person_id;
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    if (ctx.inputs.stage_id !== undefined) body.stage_id = ctx.inputs.stage_id;
    if (ctx.inputs.pipeline_id !== undefined) body.pipeline_id = ctx.inputs.pipeline_id;

    const res = await ctx.fetch(`${BASE_URL}/deals`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return await res.json<never>();
  },
  // Dynamic dropdown: load the account's pipelines so the user picks one
  // instead of typing a raw numeric id.
  loadOptions: {
    pipeline_id: async (ctx) => {
      const token = ctx.connection as unknown as { accessToken?: string; access_token?: string };
      const res = await ctx.fetch(`${BASE_URL}/pipelines`, {
        headers: { Authorization: `Bearer ${token.accessToken ?? token.access_token ?? ''}` },
      });
      const body = await res.json<{ data?: { id: number; name: string }[] }>();
      return (body.data ?? []).map((p) => ({ label: p.name, value: p.id }));
    },
  },
});

export const updateDeal = defineUnit({
  key: 'update_deal',
  displayName: 'Update Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.number().describe('Pipedrive deal ID'),
    title: z.string().optional(),
    value: z.number().optional(),
    status: z.enum(['open', 'won', 'lost', 'deleted']).optional(),
    stage_id: z.number().optional(),
  }),
  outputs: z.object({
    success: z.boolean(),
    data: z.object({
      id: z.number(),
      title: z.string(),
      value: z.number(),
      status: z.string(),
      stage_id: z.number(),
      update_time: z.string(),
    }),
  }),
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.title) body.title = ctx.inputs.title;
    if (ctx.inputs.value !== undefined) body.value = ctx.inputs.value;
    if (ctx.inputs.status) body.status = ctx.inputs.status;
    if (ctx.inputs.stage_id !== undefined) body.stage_id = ctx.inputs.stage_id;

    const res = await ctx.fetch(`${BASE_URL}/deals/${ctx.inputs.id}`, {
      method: 'PUT',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return await res.json<never>();
  },
});

export const listDeals = defineUnit({
  key: 'list_deals',
  displayName: 'List Deals',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    limit: z.number().int().min(1).max(500).default(50),
    start: z.number().int().default(0).describe('Pagination offset'),
    status: z.enum(['all_not_deleted', 'open', 'won', 'lost', 'deleted']).default('all_not_deleted'),
  }),
  outputs: z.object({
    success: z.boolean(),
    data: z.array(z.object({
      id: z.number(),
      title: z.string(),
      value: z.number(),
      currency: z.string(),
      status: z.string(),
      stage_id: z.number(),
      pipeline_id: z.number(),
      person_id: z.number().nullable(),
      org_id: z.number().nullable(),
      add_time: z.string(),
      update_time: z.string(),
    })).nullable(),
    additional_data: z.object({ pagination: z.object({ start: z.number(), limit: z.number(), more_items_in_collection: z.boolean() }) }).optional(),
  }),
  run: async (ctx) => {
    const params = new URLSearchParams({
      limit: String(ctx.inputs.limit),
      start: String(ctx.inputs.start),
      status: ctx.inputs.status,
    });
    const res = await ctx.fetch(`${BASE_URL}/deals?${params.toString()}`, {
      headers: authHeaders(ctx),
    });
    return await res.json<never>();
  },
});

// ─── Persons ─────────────────────────────────────────────────────────────────

export const createPerson = defineUnit({
  key: 'create_person',
  displayName: 'Create Person',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string(),
    email: z.string().email().optional(),
    phone: z.string().optional(),
    org_id: z.number().optional(),
  }),
  outputs: z.object({
    success: z.boolean(),
    data: z.object({
      id: z.number(),
      name: z.string(),
      email: z.array(z.object({ value: z.string(), primary: z.boolean() })),
      phone: z.array(z.object({ value: z.string(), primary: z.boolean() })),
      org_id: z.number().nullable(),
      add_time: z.string(),
      update_time: z.string(),
    }),
  }),
  run: async (ctx) => {
    const body: Record<string, unknown> = { name: ctx.inputs.name };
    if (ctx.inputs.email) body.email = [{ value: ctx.inputs.email, primary: true, label: 'work' }];
    if (ctx.inputs.phone) body.phone = [{ value: ctx.inputs.phone, primary: true, label: 'work' }];
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;

    const res = await ctx.fetch(`${BASE_URL}/persons`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return await res.json<never>();
  },
});

export const updatePerson = defineUnit({
  key: 'update_person',
  displayName: 'Update Person',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.number().describe('Pipedrive person ID'),
    name: z.string().optional(),
    email: z.string().email().optional(),
    phone: z.string().optional(),
    org_id: z.number().optional(),
  }),
  outputs: z.object({
    success: z.boolean(),
    data: z.object({
      id: z.number(),
      name: z.string(),
      email: z.array(z.object({ value: z.string(), primary: z.boolean() })),
      phone: z.array(z.object({ value: z.string(), primary: z.boolean() })),
      update_time: z.string(),
    }),
  }),
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.name) body.name = ctx.inputs.name;
    if (ctx.inputs.email) body.email = [{ value: ctx.inputs.email, primary: true, label: 'work' }];
    if (ctx.inputs.phone) body.phone = [{ value: ctx.inputs.phone, primary: true, label: 'work' }];
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;

    const res = await ctx.fetch(`${BASE_URL}/persons/${ctx.inputs.id}`, {
      method: 'PUT',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return await res.json<never>();
  },
});

// ─── Organizations ───────────────────────────────────────────────────────────

export const createOrganization = defineUnit({
  key: 'create_organization',
  displayName: 'Create Organization',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string(),
    address: z.string().optional(),
  }),
  outputs: z.object({
    success: z.boolean(),
    data: z.object({
      id: z.number(),
      name: z.string(),
      address: z.string().nullable(),
      add_time: z.string(),
      update_time: z.string(),
    }),
  }),
  run: async (ctx) => {
    const body: Record<string, unknown> = { name: ctx.inputs.name };
    if (ctx.inputs.address) body.address = ctx.inputs.address;

    const res = await ctx.fetch(`${BASE_URL}/organizations`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return await res.json<never>();
  },
});

// ─── Activities ──────────────────────────────────────────────────────────────

export const createActivity = defineUnit({
  key: 'create_activity',
  displayName: 'Create Activity',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    subject: z.string(),
    type: z.string().default('call').describe('Activity type: call, meeting, task, email, etc.'),
    due_date: z.string().describe('YYYY-MM-DD'),
    due_time: z.string().optional().describe('HH:MM'),
    duration: z.string().optional().describe('HH:MM'),
    deal_id: z.number().optional(),
    person_id: z.number().optional(),
    org_id: z.number().optional(),
    note: z.string().optional(),
  }),
  outputs: z.object({
    success: z.boolean(),
    data: z.object({
      id: z.number(),
      subject: z.string(),
      type: z.string(),
      due_date: z.string(),
      due_time: z.string().nullable(),
      duration: z.string().nullable(),
      deal_id: z.number().nullable(),
      person_id: z.number().nullable(),
      org_id: z.number().nullable(),
      add_time: z.string(),
      update_time: z.string(),
    }),
  }),
  run: async (ctx) => {
    const body: Record<string, unknown> = {
      subject: ctx.inputs.subject,
      type: ctx.inputs.type,
      due_date: ctx.inputs.due_date,
    };
    if (ctx.inputs.due_time) body.due_time = ctx.inputs.due_time;
    if (ctx.inputs.duration) body.duration = ctx.inputs.duration;
    if (ctx.inputs.deal_id !== undefined) body.deal_id = ctx.inputs.deal_id;
    if (ctx.inputs.person_id !== undefined) body.person_id = ctx.inputs.person_id;
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    if (ctx.inputs.note) body.note = ctx.inputs.note;

    const res = await ctx.fetch(`${BASE_URL}/activities`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return await res.json<never>();
  },
});
