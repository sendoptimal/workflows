/**
 * Pipedrive actions.
 *
 * Every id-like field is a dynamic dropdown (loadOptions) so a flow author picks
 * a pipeline / stage / person / organization / owner by name instead of pasting
 * a raw numeric id. Stage options cascade from the chosen pipeline (dependsOn).
 *
 * Per-company CUSTOM FIELDS are surfaced via a `custom_fields` map whose keys are
 * seeded from the entity's *Fields endpoint (dealFields/personFields/…). Pipedrive
 * v1 accepts custom field values as top-level body keys (the 40-char field hash),
 * so we merge the map into the request body.
 *
 * All requests go through `assertOk`, so a Pipedrive error surfaces to the user
 * as Pipedrive's own message instead of a generic output-validation failure.
 */
import { z } from 'zod';
import { assertOk, defineUnit, getAccessToken } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem, SafeFetch } from '@ncb/sdk';

const V1 = 'https://api.pipedrive.com/v1';
const V2 = 'https://api.pipedrive.com/api/v2';

function bearer(connection: unknown): string {
  return `Bearer ${getAccessToken(connection)}`;
}

async function getJson<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  action: string,
): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: bearer(connection) } });
  await assertOk(res, { provider: 'Pipedrive', action });
  return res.json<T>();
}

async function sendJson<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body: Record<string, unknown>,
  action: string,
): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { Authorization: bearer(connection), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  await assertOk(res, { provider: 'Pipedrive', action });
  return res.json<T>();
}

/** Permissive write-result shape: keeps `success`/`data` for the picker but never
 *  rejects Pipedrive's actual response (which reshapes between API versions). */
const writeOutput = z
  .object({
    success: z.boolean().optional(),
    data: z.unknown(),
    related_objects: z.unknown().optional(),
  })
  .catchall(z.unknown());

// ─── loadOptions ────────────────────────────────────────────────────────────

const loadPipelines = async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
  const b = await getJson<{ data?: { id: number; name: string }[] }>(
    ctx.fetch,
    ctx.connection,
    `${V1}/pipelines`,
    'load pipelines',
  );
  return (b.data ?? []).map((p) => ({ label: p.name, value: p.id }));
};

const loadStages = async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
  const pid = ctx.dependsOn.pipeline_id;
  const url =
    pid !== undefined && pid !== null && pid !== ''
      ? `${V2}/stages?pipeline_id=${Number(pid)}`
      : `${V2}/stages`;
  const b = await getJson<{ data?: { id: number; name: string }[] }>(
    ctx.fetch,
    ctx.connection,
    url,
    'load stages',
  );
  return (b.data ?? []).map((s) => ({ label: s.name, value: s.id }));
};

const loadUsers = async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
  const b = await getJson<{
    data?: { id: number; name: string; email: string; active_flag: boolean }[];
  }>(ctx.fetch, ctx.connection, `${V1}/users`, 'load users');
  return (b.data ?? [])
    .filter((u) => u.active_flag)
    .map((u) => ({ label: u.email ? `${u.name} (${u.email})` : u.name, value: u.id }));
};

function makeEntityLoader(path: string, labelKey: 'name' | 'title') {
  return async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
    const b = await getJson<{ data?: Record<string, unknown>[] }>(
      ctx.fetch,
      ctx.connection,
      `${V2}/${path}?limit=100&sort_by=update_time&sort_direction=desc`,
      `load ${path}`,
    );
    return (b.data ?? []).map((row) => ({
      label: String(row[labelKey] ?? row.id),
      value: row.id as number,
    }));
  };
}
const loadPersons = makeEntityLoader('persons', 'name');
const loadOrgs = makeEntityLoader('organizations', 'name');
const loadDeals = makeEntityLoader('deals', 'title');

const loadActivityTypes = async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
  const b = await getJson<{ data?: { name: string; key_string: string }[] }>(
    ctx.fetch,
    ctx.connection,
    `${V1}/activityTypes`,
    'load activity types',
  );
  return (b.data ?? []).map((t) => ({ label: t.name, value: t.key_string }));
};

/** Discovery loader for an entity's editable custom fields → seeds the
 *  `custom_fields` map keys (value = field hash, label = human name). */
function makeFieldLoader(endpoint: string) {
  return async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
    const b = await getJson<{ data?: { key: string; name: string; edit_flag?: boolean }[] }>(
      ctx.fetch,
      ctx.connection,
      `${V1}/${endpoint}`,
      'load custom fields',
    );
    return (b.data ?? []).filter((f) => f.edit_flag).map((f) => ({ label: f.name, value: f.key }));
  };
}
const loadDealFields = makeFieldLoader('dealFields');
const loadPersonFields = makeFieldLoader('personFields');
const loadOrgFields = makeFieldLoader('organizationFields');

/** Merge a custom-fields map into a v1 request body (hash → value, top-level). */
function mergeCustomFields(body: Record<string, unknown>, custom?: Record<string, unknown>): void {
  if (!custom) return;
  for (const [k, v] of Object.entries(custom)) body[k] = v;
}

const customFieldsInput = z
  .record(z.string(), z.unknown())
  .optional()
  .meta({ title: 'Custom Fields', description: 'Values for your Pipedrive custom fields.' });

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
    pipeline_id: z.number().optional().meta({ title: 'Pipeline' }),
    stage_id: z.number().optional().meta({ title: 'Stage' }),
    person_id: z.number().optional().meta({ title: 'Person' }),
    org_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    custom_fields: customFieldsInput,
  }),
  outputs: writeOutput,
  loadOptions: {
    pipeline_id: loadPipelines,
    stage_id: loadStages,
    person_id: loadPersons,
    org_id: loadOrgs,
    owner_id: loadUsers,
    custom_fields: loadDealFields,
  },
  run: async (ctx) => {
    const body: Record<string, unknown> = {
      title: ctx.inputs.title,
      currency: ctx.inputs.currency,
    };
    if (ctx.inputs.value !== undefined) body.value = ctx.inputs.value;
    if (ctx.inputs.pipeline_id !== undefined) body.pipeline_id = ctx.inputs.pipeline_id;
    if (ctx.inputs.stage_id !== undefined) body.stage_id = ctx.inputs.stage_id;
    if (ctx.inputs.person_id !== undefined) body.person_id = ctx.inputs.person_id;
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    if (ctx.inputs.owner_id !== undefined) body.user_id = ctx.inputs.owner_id;
    mergeCustomFields(body, ctx.inputs.custom_fields);
    return sendJson(ctx.fetch, ctx.connection, `${V1}/deals`, 'POST', body, 'create deal');
  },
});

export const updateDeal = defineUnit({
  key: 'update_deal',
  displayName: 'Update Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.number().meta({ title: 'Deal' }),
    title: z.string().optional(),
    value: z.number().optional(),
    status: z.enum(['open', 'won', 'lost', 'deleted']).optional(),
    pipeline_id: z.number().optional().meta({ title: 'Pipeline' }),
    stage_id: z.number().optional().meta({ title: 'Stage' }),
    person_id: z.number().optional().meta({ title: 'Person' }),
    org_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    custom_fields: customFieldsInput,
  }),
  outputs: writeOutput,
  loadOptions: {
    id: loadDeals,
    pipeline_id: loadPipelines,
    stage_id: loadStages,
    person_id: loadPersons,
    org_id: loadOrgs,
    owner_id: loadUsers,
    custom_fields: loadDealFields,
  },
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.title) body.title = ctx.inputs.title;
    if (ctx.inputs.value !== undefined) body.value = ctx.inputs.value;
    if (ctx.inputs.status) body.status = ctx.inputs.status;
    if (ctx.inputs.pipeline_id !== undefined) body.pipeline_id = ctx.inputs.pipeline_id;
    if (ctx.inputs.stage_id !== undefined) body.stage_id = ctx.inputs.stage_id;
    if (ctx.inputs.person_id !== undefined) body.person_id = ctx.inputs.person_id;
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    if (ctx.inputs.owner_id !== undefined) body.user_id = ctx.inputs.owner_id;
    mergeCustomFields(body, ctx.inputs.custom_fields);
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V1}/deals/${ctx.inputs.id}`,
      'PUT',
      body,
      'update deal',
    );
  },
});

export const listDeals = defineUnit({
  key: 'list_deals',
  displayName: 'List Deals',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    limit: z.number().int().min(1).max(500).default(50),
    start: z.number().int().default(0).describe('Pagination offset'),
    status: z
      .enum(['all_not_deleted', 'open', 'won', 'lost', 'deleted'])
      .default('all_not_deleted'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({
      limit: String(ctx.inputs.limit),
      start: String(ctx.inputs.start),
      status: ctx.inputs.status,
    });
    return getJson(ctx.fetch, ctx.connection, `${V1}/deals?${params.toString()}`, 'list deals');
  },
});

export const findDeal = defineUnit({
  key: 'find_deal',
  displayName: 'Find Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    term: z.string().min(2).describe('Search term (min 2 chars).'),
    exact_match: z.boolean().default(false),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({ term: ctx.inputs.term });
    if (ctx.inputs.exact_match) params.set('exact_match', 'true');
    return getJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/deals/search?${params.toString()}`,
      'find deal',
    );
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
    org_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    custom_fields: customFieldsInput,
  }),
  outputs: writeOutput,
  loadOptions: { org_id: loadOrgs, owner_id: loadUsers, custom_fields: loadPersonFields },
  run: async (ctx) => {
    const body: Record<string, unknown> = { name: ctx.inputs.name };
    if (ctx.inputs.email) body.email = [{ value: ctx.inputs.email, primary: true, label: 'work' }];
    if (ctx.inputs.phone) body.phone = [{ value: ctx.inputs.phone, primary: true, label: 'work' }];
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    mergeCustomFields(body, ctx.inputs.custom_fields);
    return sendJson(ctx.fetch, ctx.connection, `${V1}/persons`, 'POST', body, 'create person');
  },
});

export const updatePerson = defineUnit({
  key: 'update_person',
  displayName: 'Update Person',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.number().meta({ title: 'Person' }),
    name: z.string().optional(),
    email: z.string().email().optional(),
    phone: z.string().optional(),
    org_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    custom_fields: customFieldsInput,
  }),
  outputs: writeOutput,
  loadOptions: {
    id: loadPersons,
    org_id: loadOrgs,
    owner_id: loadUsers,
    custom_fields: loadPersonFields,
  },
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.name) body.name = ctx.inputs.name;
    if (ctx.inputs.email) body.email = [{ value: ctx.inputs.email, primary: true, label: 'work' }];
    if (ctx.inputs.phone) body.phone = [{ value: ctx.inputs.phone, primary: true, label: 'work' }];
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    mergeCustomFields(body, ctx.inputs.custom_fields);
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V1}/persons/${ctx.inputs.id}`,
      'PUT',
      body,
      'update person',
    );
  },
});

export const findPerson = defineUnit({
  key: 'find_person',
  displayName: 'Find Person',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    term: z.string().min(2).describe('Search term (min 2 chars) — name, email, or phone.'),
    exact_match: z.boolean().default(false),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({ term: ctx.inputs.term });
    if (ctx.inputs.exact_match) params.set('exact_match', 'true');
    return getJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/persons/search?${params.toString()}`,
      'find person',
    );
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
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    custom_fields: customFieldsInput,
  }),
  outputs: writeOutput,
  loadOptions: { owner_id: loadUsers, custom_fields: loadOrgFields },
  run: async (ctx) => {
    const body: Record<string, unknown> = { name: ctx.inputs.name };
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    mergeCustomFields(body, ctx.inputs.custom_fields);
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V1}/organizations`,
      'POST',
      body,
      'create organization',
    );
  },
});

export const updateOrganization = defineUnit({
  key: 'update_organization',
  displayName: 'Update Organization',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.number().meta({ title: 'Organization' }),
    name: z.string().optional(),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    custom_fields: customFieldsInput,
  }),
  outputs: writeOutput,
  loadOptions: { id: loadOrgs, owner_id: loadUsers, custom_fields: loadOrgFields },
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.name) body.name = ctx.inputs.name;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    mergeCustomFields(body, ctx.inputs.custom_fields);
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V1}/organizations/${ctx.inputs.id}`,
      'PUT',
      body,
      'update organization',
    );
  },
});

export const findOrganization = defineUnit({
  key: 'find_organization',
  displayName: 'Find Organization',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    term: z.string().min(2).describe('Search term (min 2 chars).'),
    exact_match: z.boolean().default(false),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({ term: ctx.inputs.term });
    if (ctx.inputs.exact_match) params.set('exact_match', 'true');
    return getJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/organizations/search?${params.toString()}`,
      'find organization',
    );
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
    type: z.string().default('call').meta({ title: 'Activity Type' }),
    due_date: z.string().describe('YYYY-MM-DD'),
    due_time: z.string().optional().describe('HH:MM'),
    duration: z.string().optional().describe('HH:MM'),
    deal_id: z.number().optional().meta({ title: 'Deal' }),
    person_id: z.number().optional().meta({ title: 'Person' }),
    org_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Assigned To' }),
    note: z.string().optional(),
  }),
  outputs: writeOutput,
  loadOptions: {
    type: loadActivityTypes,
    deal_id: loadDeals,
    person_id: loadPersons,
    org_id: loadOrgs,
    owner_id: loadUsers,
  },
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
    if (ctx.inputs.owner_id !== undefined) body.user_id = ctx.inputs.owner_id;
    if (ctx.inputs.note) body.note = ctx.inputs.note;
    return sendJson(ctx.fetch, ctx.connection, `${V1}/activities`, 'POST', body, 'create activity');
  },
});

// ─── Notes & followers ───────────────────────────────────────────────────────

export const createNote = defineUnit({
  key: 'create_note',
  displayName: 'Create Note',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    content: z.string().describe('Note content (supports HTML).'),
    deal_id: z.number().optional().meta({ title: 'Deal' }),
    person_id: z.number().optional().meta({ title: 'Person' }),
    org_id: z.number().optional().meta({ title: 'Organization' }),
  }),
  outputs: writeOutput,
  loadOptions: { deal_id: loadDeals, person_id: loadPersons, org_id: loadOrgs },
  run: async (ctx) => {
    if (
      ctx.inputs.deal_id === undefined &&
      ctx.inputs.person_id === undefined &&
      ctx.inputs.org_id === undefined
    ) {
      throw new Error('A note must be attached to a deal, person, or organization.');
    }
    const body: Record<string, unknown> = { content: ctx.inputs.content };
    if (ctx.inputs.deal_id !== undefined) body.deal_id = ctx.inputs.deal_id;
    if (ctx.inputs.person_id !== undefined) body.person_id = ctx.inputs.person_id;
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    return sendJson(ctx.fetch, ctx.connection, `${V1}/notes`, 'POST', body, 'create note');
  },
});

export const addDealFollower = defineUnit({
  key: 'add_deal_follower',
  displayName: 'Add Follower to Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    deal_id: z.number().meta({ title: 'Deal' }),
    user_id: z.number().meta({ title: 'User' }),
  }),
  outputs: writeOutput,
  loadOptions: { deal_id: loadDeals, user_id: loadUsers },
  run: async (ctx) =>
    sendJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/deals/${ctx.inputs.deal_id}/followers`,
      'POST',
      { user_id: ctx.inputs.user_id },
      'add deal follower',
    ),
});

export const pipedriveUnits = [
  createDeal,
  updateDeal,
  listDeals,
  findDeal,
  createPerson,
  updatePerson,
  findPerson,
  createOrganization,
  updateOrganization,
  findOrganization,
  createActivity,
  createNote,
  addDealFollower,
] as const;
