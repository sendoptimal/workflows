/**
 * Strapi v5 actions over the REST API (https://docs.strapi.io/cms/api/rest).
 *
 * Content types are user-defined, so each action takes the collection's
 * `pluralApiId` (e.g. "articles") and a free-form `data` object. Strapi wraps
 * payloads as `{ data: {...} }` and returns `{ data, meta }`. v5 addresses a
 * single document by its string `documentId`.
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { strapiCreds, authHeaders } from './strapi.js';

const collection = z.string().min(1).describe('The collection\'s plural API ID, e.g. "articles".');

export const createEntry = defineUnit({
  key: 'create_entry',
  displayName: 'Create Entry',
  description: 'Create an entry in a Strapi collection.',
  category: 'data',
  version: 1,
  auth: { type: 'apiToken', required: true },
  inputs: z.object({
    collection,
    data: z
      .record(z.string(), z.unknown())
      .describe('The entry fields, e.g. { "title": "Hello" }.'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { base, token } = strapiCreds(ctx.connection);
    const res = await ctx.fetch(`${base}/${encodeURIComponent(ctx.inputs.collection)}`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ data: ctx.inputs.data }),
    });
    return res.json();
  },
});

export const updateEntry = defineUnit({
  key: 'update_entry',
  displayName: 'Update Entry',
  description: 'Update an entry by its documentId.',
  category: 'data',
  version: 1,
  auth: { type: 'apiToken', required: true },
  inputs: z.object({
    collection,
    documentId: z.string().describe("The entry's documentId (Strapi v5)."),
    data: z.record(z.string(), z.unknown()),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { base, token } = strapiCreds(ctx.connection);
    const res = await ctx.fetch(
      `${base}/${encodeURIComponent(ctx.inputs.collection)}/${encodeURIComponent(ctx.inputs.documentId)}`,
      {
        method: 'PUT',
        headers: authHeaders(token),
        body: JSON.stringify({ data: ctx.inputs.data }),
      },
    );
    return res.json();
  },
});

export const getEntry = defineUnit({
  key: 'get_entry',
  displayName: 'Get Entry',
  description: 'Retrieve a single entry by its documentId.',
  category: 'data',
  version: 1,
  auth: { type: 'apiToken', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    collection,
    documentId: z.string(),
    populate: z.string().optional().describe('Relations to populate, e.g. "*" or "author,cover".'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { base, token } = strapiCreds(ctx.connection);
    const params = new URLSearchParams();
    if (ctx.inputs.populate) params.set('populate', ctx.inputs.populate);
    const qs = params.toString();
    const res = await ctx.fetch(
      `${base}/${encodeURIComponent(ctx.inputs.collection)}/${encodeURIComponent(ctx.inputs.documentId)}${qs ? `?${qs}` : ''}`,
      { headers: authHeaders(token, false) },
    );
    return res.json();
  },
});

export const findEntries = defineUnit({
  key: 'find_entries',
  displayName: 'Find Entries',
  description: 'List entries in a collection, with optional sorting, pagination, and populate.',
  category: 'data',
  version: 1,
  auth: { type: 'apiToken', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    collection,
    sort: z.string().optional().describe('Sort expression, e.g. "createdAt:desc".'),
    page: z.number().int().min(1).default(1),
    pageSize: z.number().int().min(1).max(100).default(25),
    populate: z.string().optional().describe('Relations to populate, e.g. "*".'),
    query: z
      .string()
      .optional()
      .describe('Advanced raw query string for filters, e.g. "filters[title][$contains]=hello".'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { base, token } = strapiCreds(ctx.connection);
    const params = new URLSearchParams();
    params.set('pagination[page]', String(ctx.inputs.page));
    params.set('pagination[pageSize]', String(ctx.inputs.pageSize));
    if (ctx.inputs.sort) params.set('sort', ctx.inputs.sort);
    if (ctx.inputs.populate) params.set('populate', ctx.inputs.populate);
    // Advanced filters: append the user's raw querystring verbatim.
    const base_qs = params.toString();
    const extra = ctx.inputs.query?.trim().replace(/^[?&]/, '');
    const qs = extra ? `${base_qs}&${extra}` : base_qs;
    const res = await ctx.fetch(`${base}/${encodeURIComponent(ctx.inputs.collection)}?${qs}`, {
      headers: authHeaders(token, false),
    });
    return res.json();
  },
});

export const deleteEntry = defineUnit({
  key: 'delete_entry',
  displayName: 'Delete Entry',
  description: 'Delete an entry by its documentId.',
  category: 'data',
  version: 1,
  auth: { type: 'apiToken', required: true },
  inputs: z.object({
    collection,
    documentId: z.string(),
  }),
  outputs: z.object({ deleted: z.boolean(), documentId: z.string() }),
  run: async (ctx) => {
    const { base, token } = strapiCreds(ctx.connection);
    const res = await ctx.fetch(
      `${base}/${encodeURIComponent(ctx.inputs.collection)}/${encodeURIComponent(ctx.inputs.documentId)}`,
      { method: 'DELETE', headers: authHeaders(token, false) },
    );
    // Strapi returns 204 No Content on a successful delete.
    if (res.status !== 204 && (res.status < 200 || res.status >= 300)) {
      const text = await res.text();
      throw new Error(`Strapi delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
    }
    return { deleted: true, documentId: ctx.inputs.documentId };
  },
});

export const strapiUnits = [createEntry, updateEntry, getEntry, findEntries, deleteEntry] as const;
