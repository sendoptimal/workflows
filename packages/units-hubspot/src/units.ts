import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

const BASE_URL = 'https://api.hubapi.com';

function authHeaders(ctx: { connection: unknown }): Record<string, string> {
  return { Authorization: `Bearer ${(ctx.connection as { access_token: string }).access_token}` };
}

// ─── Contacts ────────────────────────────────────────────────────────────────

export const createContact = defineUnit({
  key: 'create_contact',
  displayName: 'Create Contact',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    email: z.string().email(),
    firstname: z.string().optional(),
    lastname: z.string().optional(),
    phone: z.string().optional(),
    company: z.string().optional(),
  }),
  outputs: z.object({
    id: z.string(),
    properties: z.record(z.string(), z.string().nullable()),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  run: async (ctx) => {
    const properties: Record<string, string> = { email: ctx.inputs.email };
    if (ctx.inputs.firstname) properties.firstname = ctx.inputs.firstname;
    if (ctx.inputs.lastname) properties.lastname = ctx.inputs.lastname;
    if (ctx.inputs.phone) properties.phone = ctx.inputs.phone;
    if (ctx.inputs.company) properties.company = ctx.inputs.company;

    const res = await ctx.fetch(`${BASE_URL}/crm/v3/objects/contacts`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties }),
    });
    return await res.json<never>();
  },
});

export const getContact = defineUnit({
  key: 'get_contact',
  displayName: 'Get Contact',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    contactId: z.string().describe('HubSpot contact ID'),
  }),
  outputs: z.object({
    id: z.string(),
    properties: z.record(z.string(), z.string().nullable()),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  run: async (ctx) => {
    const res = await ctx.fetch(`${BASE_URL}/crm/v3/objects/contacts/${ctx.inputs.contactId}`, {
      headers: authHeaders(ctx),
    });
    return await res.json<never>();
  },
});

export const listContacts = defineUnit({
  key: 'list_contacts',
  displayName: 'List Contacts',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    limit: z.number().int().min(1).max(100).default(10),
    after: z.string().optional().describe('Pagination cursor'),
  }),
  outputs: z.object({
    results: z.array(z.object({
      id: z.string(),
      properties: z.record(z.string(), z.string().nullable()),
      createdAt: z.string(),
      updatedAt: z.string(),
    })),
    paging: z.object({ next: z.object({ after: z.string() }).optional() }).optional(),
  }),
  run: async (ctx) => {
    const params = new URLSearchParams({ limit: String(ctx.inputs.limit) });
    if (ctx.inputs.after) params.set('after', ctx.inputs.after);
    const res = await ctx.fetch(`${BASE_URL}/crm/v3/objects/contacts?${params.toString()}`, {
      headers: authHeaders(ctx),
    });
    return await res.json<never>();
  },
});

// ─── Deals ───────────────────────────────────────────────────────────────────

export const createDeal = defineUnit({
  key: 'create_deal',
  displayName: 'Create Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    dealname: z.string(),
    amount: z.string().optional().describe('Deal amount as string'),
    pipeline: z.string().optional(),
    dealstage: z.string().optional(),
    closedate: z.string().optional().describe('ISO 8601 close date'),
  }),
  outputs: z.object({
    id: z.string(),
    properties: z.record(z.string(), z.string().nullable()),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  run: async (ctx) => {
    const properties: Record<string, string> = { dealname: ctx.inputs.dealname };
    if (ctx.inputs.amount) properties.amount = ctx.inputs.amount;
    if (ctx.inputs.pipeline) properties.pipeline = ctx.inputs.pipeline;
    if (ctx.inputs.dealstage) properties.dealstage = ctx.inputs.dealstage;
    if (ctx.inputs.closedate) properties.closedate = ctx.inputs.closedate;

    const res = await ctx.fetch(`${BASE_URL}/crm/v3/objects/deals`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties }),
    });
    return await res.json<never>();
  },
});

export const updateDeal = defineUnit({
  key: 'update_deal',
  displayName: 'Update Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    dealId: z.string(),
    dealname: z.string().optional(),
    amount: z.string().optional(),
    dealstage: z.string().optional(),
    closedate: z.string().optional(),
  }),
  outputs: z.object({
    id: z.string(),
    properties: z.record(z.string(), z.string().nullable()),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  run: async (ctx) => {
    const properties: Record<string, string> = {};
    if (ctx.inputs.dealname) properties.dealname = ctx.inputs.dealname;
    if (ctx.inputs.amount) properties.amount = ctx.inputs.amount;
    if (ctx.inputs.dealstage) properties.dealstage = ctx.inputs.dealstage;
    if (ctx.inputs.closedate) properties.closedate = ctx.inputs.closedate;

    const res = await ctx.fetch(`${BASE_URL}/crm/v3/objects/deals/${ctx.inputs.dealId}`, {
      method: 'PATCH',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties }),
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
    limit: z.number().int().min(1).max(100).default(10),
    after: z.string().optional().describe('Pagination cursor'),
  }),
  outputs: z.object({
    results: z.array(z.object({
      id: z.string(),
      properties: z.record(z.string(), z.string().nullable()),
      createdAt: z.string(),
      updatedAt: z.string(),
    })),
    paging: z.object({ next: z.object({ after: z.string() }).optional() }).optional(),
  }),
  run: async (ctx) => {
    const params = new URLSearchParams({ limit: String(ctx.inputs.limit) });
    if (ctx.inputs.after) params.set('after', ctx.inputs.after);
    const res = await ctx.fetch(`${BASE_URL}/crm/v3/objects/deals?${params.toString()}`, {
      headers: authHeaders(ctx),
    });
    return await res.json<never>();
  },
});

// ─── Companies ───────────────────────────────────────────────────────────────

export const createCompany = defineUnit({
  key: 'create_company',
  displayName: 'Create Company',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string(),
    domain: z.string().optional(),
    industry: z.string().optional(),
    phone: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    country: z.string().optional(),
  }),
  outputs: z.object({
    id: z.string(),
    properties: z.record(z.string(), z.string().nullable()),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  run: async (ctx) => {
    const properties: Record<string, string> = { name: ctx.inputs.name };
    if (ctx.inputs.domain) properties.domain = ctx.inputs.domain;
    if (ctx.inputs.industry) properties.industry = ctx.inputs.industry;
    if (ctx.inputs.phone) properties.phone = ctx.inputs.phone;
    if (ctx.inputs.city) properties.city = ctx.inputs.city;
    if (ctx.inputs.state) properties.state = ctx.inputs.state;
    if (ctx.inputs.country) properties.country = ctx.inputs.country;

    const res = await ctx.fetch(`${BASE_URL}/crm/v3/objects/companies`, {
      method: 'POST',
      headers: { ...authHeaders(ctx), 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties }),
    });
    return await res.json<never>();
  },
});
