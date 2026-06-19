/**
 * Typeform actions. Each calls the Typeform REST API with the connection's OAuth
 * user token (Bearer). Responses route through `assertOk` so a non-2xx surfaces
 * Typeform's real error message.
 *
 * Docs: https://www.typeform.com/developers/
 */
import { z } from 'zod';
import { assertOk, defineUnit } from '@ncb/sdk';
import { TYPEFORM_API, loadFormOptions, tfHeaders } from './typeform.js';

const formField = z.string().meta({
  title: 'Form',
  description: 'The Typeform form to act on.',
});

export const getForm = defineUnit({
  key: 'get_form',
  displayName: 'Get Form',
  description: 'Retrieve a form definition (fields, settings, theme).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  loadOptions: { form_id: loadFormOptions },
  inputs: z.object({ form_id: formField }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(`${TYPEFORM_API}/forms/${encodeURIComponent(ctx.inputs.form_id)}`, {
      headers: tfHeaders(ctx.connection),
    });
    await assertOk(res, { provider: 'Typeform', action: 'get form' });
    return await res.json();
  },
});

export const listResponses = defineUnit({
  key: 'list_responses',
  displayName: 'List Responses',
  description: 'Retrieve submitted responses for a form.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  loadOptions: { form_id: loadFormOptions },
  inputs: z.object({
    form_id: formField,
    page_size: z.number().int().min(1).max(1000).default(25).meta({
      title: 'Page Size',
      description: 'Maximum number of responses to return (1–1000).',
    }),
    completed: z.boolean().default(true).meta({
      title: 'Completed Only',
      description: 'If on, return only completed submissions.',
    }),
    since: z.string().optional().meta({
      title: 'Since',
      description:
        'Only responses submitted after this time (ISO 8601 UTC, e.g. 2026-01-01T00:00:00, or a unix timestamp).',
    }),
    until: z.string().optional().meta({
      title: 'Until',
      description: 'Only responses submitted before this time (ISO 8601 UTC, or a unix timestamp).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({
      page_size: String(ctx.inputs.page_size),
      completed: String(ctx.inputs.completed),
    });
    if (ctx.inputs.since) params.set('since', ctx.inputs.since);
    if (ctx.inputs.until) params.set('until', ctx.inputs.until);
    const res = await ctx.fetch(
      `${TYPEFORM_API}/forms/${encodeURIComponent(ctx.inputs.form_id)}/responses?${params.toString()}`,
      { headers: tfHeaders(ctx.connection) },
    );
    await assertOk(res, { provider: 'Typeform', action: 'list responses' });
    return await res.json();
  },
});

export const deleteResponses = defineUnit({
  key: 'delete_responses',
  displayName: 'Delete Responses',
  description: 'Delete one or more responses from a form by response id.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { form_id: loadFormOptions },
  inputs: z.object({
    form_id: formField,
    response_ids: z.string().min(1).meta({
      title: 'Response IDs',
      description: 'Comma-separated response ids (tokens) to delete (up to 1000).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const ids = ctx.inputs.response_ids
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const params = new URLSearchParams({ included_response_ids: ids.join(',') });
    const res = await ctx.fetch(
      `${TYPEFORM_API}/forms/${encodeURIComponent(ctx.inputs.form_id)}/responses?${params.toString()}`,
      { method: 'DELETE', headers: tfHeaders(ctx.connection) },
    );
    await assertOk(res, { provider: 'Typeform', action: 'delete responses' });
    return { ok: true, requested: ids.length };
  },
});

export const typeformUnits = [getForm, listResponses, deleteResponses] as const;
