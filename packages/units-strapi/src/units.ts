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

const collection = z.string().min(1).meta({
  title: 'Collection',
  description:
    'The collection to work with, given by its plural API ID, e.g. "articles" or "blog-posts".',
});

export const createEntry = defineUnit({
  key: 'create_entry',
  displayName: 'Create Entry',
  description: 'Create an entry in a Strapi collection.',
  category: 'data',
  version: 1,
  auth: { type: 'apiToken', required: true },
  inputs: z.object({
    collection,
    data: z.record(z.string(), z.unknown()).meta({
      title: 'Fields',
      description: 'The field values for the new entry, e.g. { "title": "Hello", "body": "..." }.',
    }),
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
    documentId: z.string().meta({
      title: 'Entry',
      description:
        'The documentId of the entry to update (Strapi v5 identifies entries by this ID).',
    }),
    data: z.record(z.string(), z.unknown()).meta({
      title: 'Fields',
      description:
        'The field values to change on the entry. Only the fields you include are updated.',
    }),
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
    documentId: z.string().meta({
      title: 'Entry',
      description:
        'The documentId of the entry to retrieve (Strapi v5 identifies entries by this ID).',
    }),
    populate: z.string().optional().meta({
      title: 'Populate Relations',
      description: 'Related data to include in the result, e.g. "*" for all, or "author,cover".',
    }),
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
    sort: z.string().optional().meta({
      title: 'Sort By',
      description: 'How to order results, e.g. "createdAt:desc" or "title:asc".',
    }),
    page: z.number().int().min(1).default(1).meta({
      title: 'Page',
      description: 'Which page of results to return, starting at 1.',
    }),
    pageSize: z.number().int().min(1).max(100).default(25).meta({
      title: 'Page Size',
      description: 'How many entries to return per page (1–100).',
    }),
    populate: z.string().optional().meta({
      title: 'Populate Relations',
      description: 'Related data to include in each result, e.g. "*" for all relations.',
    }),
    query: z.string().optional().meta({
      title: 'Advanced Filter',
      description:
        'An optional raw Strapi query string for filtering, e.g. "filters[title][$contains]=hello".',
    }),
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
    documentId: z.string().meta({
      title: 'Entry',
      description:
        'The documentId of the entry to delete (Strapi v5 identifies entries by this ID).',
    }),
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
