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

function makeEntityLoader(path: string, labelKey: 'name' | 'title' | 'subject') {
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
const loadProducts = makeEntityLoader('products', 'name');
const loadActivities = makeEntityLoader('activities', 'subject');

/** Projects picker (v2). No sort params — keeps the call within the GA surface. */
const loadProjects = async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
  const b = await getJson<{ data?: { id: number; title: string }[] }>(
    ctx.fetch,
    ctx.connection,
    `${V2}/projects?limit=100`,
    'load projects',
  );
  return (b.data ?? []).map((p) => ({ label: p.title || String(p.id), value: p.id }));
};

/** Leads picker. Lead ids are UUID strings (not numeric), so value is a string. */
const loadLeads = async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
  const b = await getJson<{ data?: { id: string; title: string }[] }>(
    ctx.fetch,
    ctx.connection,
    `${V1}/leads?limit=100`,
    'load leads',
  );
  return (b.data ?? []).map((l) => ({ label: l.title || l.id, value: l.id }));
};

/** Deal-label options — read from the dealFields "label" enum (id → human name). */
const loadDealLabels = async (ctx: LoadOptionsContext): Promise<OptionItem[]> => {
  const b = await getJson<{
    data?: { key: string; options?: { id: number | string; label: string }[] }[];
  }>(ctx.fetch, ctx.connection, `${V1}/dealFields`, 'load deal labels');
  const labelField = (b.data ?? []).find((f) => f.key === 'label');
  return (labelField?.options ?? []).map((o) => ({ label: o.label, value: o.id }));
};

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

// ─── Shared helpers for the parity expansion ─────────────────────────────────

/** Parse a comma/space-separated list of numeric ids. */
function splitNums(v: string | undefined): number[] {
  if (!v) return [];
  return v
    .split(/[\s,]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n !== 0);
}

/** First matched record from a v2 `*_search` response (`data.items[].item`). */
function firstSearchItem(
  body: { data?: { items?: { item?: Record<string, unknown> }[] } } | undefined,
): Record<string, unknown> | null {
  return body?.data?.items?.[0]?.item ?? null;
}

/** Generate a "Get X by ID" search unit (GET by id, dropdown-seeded). */
function makeGetById(args: {
  key: string;
  displayName: string;
  title: string;
  urlFor: (id: string) => string;
  idLoader?: (ctx: LoadOptionsContext) => Promise<OptionItem[]>;
  idIsString?: boolean;
}) {
  const idSchema = (args.idIsString ? z.string() : z.number()).meta({ title: args.title });
  return defineUnit({
    key: args.key,
    displayName: args.displayName,
    category: 'data',
    version: 1,
    auth: { type: 'oauth2', required: true },
    retry: { maxAttempts: 3, backoffMs: 250 },
    inputs: z.object({ id: idSchema }),
    outputs: z.unknown(),
    ...(args.idLoader ? { loadOptions: { id: args.idLoader } } : {}),
    run: async (ctx) =>
      getJson(ctx.fetch, ctx.connection, args.urlFor(String(ctx.inputs.id)), args.key),
  });
}

// ─── Leads ───────────────────────────────────────────────────────────────────

export const createLead = defineUnit({
  key: 'create_lead',
  displayName: 'Create Lead',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    title: z.string(),
    person_id: z.number().optional().meta({ title: 'Person' }),
    organization_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    value_amount: z.number().optional().meta({ title: 'Value' }),
    value_currency: z.string().optional().meta({ title: 'Currency' }),
    expected_close_date: z.string().optional().describe('YYYY-MM-DD'),
    label_ids: z
      .string()
      .optional()
      .meta({ title: 'Label IDs', description: 'Comma-separated lead label IDs.' }),
  }),
  outputs: writeOutput,
  loadOptions: { person_id: loadPersons, organization_id: loadOrgs, owner_id: loadUsers },
  run: async (ctx) => {
    if (ctx.inputs.person_id === undefined && ctx.inputs.organization_id === undefined) {
      throw new Error('A lead must be linked to a person or an organization.');
    }
    const body: Record<string, unknown> = { title: ctx.inputs.title };
    if (ctx.inputs.person_id !== undefined) body.person_id = ctx.inputs.person_id;
    if (ctx.inputs.organization_id !== undefined) body.organization_id = ctx.inputs.organization_id;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    if (ctx.inputs.value_amount !== undefined) {
      body.value = {
        amount: ctx.inputs.value_amount,
        currency: ctx.inputs.value_currency ?? 'USD',
      };
    }
    if (ctx.inputs.expected_close_date) body.expected_close_date = ctx.inputs.expected_close_date;
    const labels = splitNums(ctx.inputs.label_ids);
    if (labels.length) body.label_ids = labels;
    return sendJson(ctx.fetch, ctx.connection, `${V1}/leads`, 'POST', body, 'create lead');
  },
});

export const updateLead = defineUnit({
  key: 'update_lead',
  displayName: 'Update Lead',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.string().meta({ title: 'Lead' }),
    title: z.string().optional(),
    person_id: z.number().optional().meta({ title: 'Person' }),
    organization_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    value_amount: z.number().optional().meta({ title: 'Value' }),
    value_currency: z.string().optional().meta({ title: 'Currency' }),
    expected_close_date: z.string().optional().describe('YYYY-MM-DD'),
    label_ids: z
      .string()
      .optional()
      .meta({ title: 'Label IDs', description: 'Comma-separated lead label IDs.' }),
    is_archived: z.boolean().optional(),
  }),
  outputs: writeOutput,
  loadOptions: {
    id: loadLeads,
    person_id: loadPersons,
    organization_id: loadOrgs,
    owner_id: loadUsers,
  },
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.title) body.title = ctx.inputs.title;
    if (ctx.inputs.person_id !== undefined) body.person_id = ctx.inputs.person_id;
    if (ctx.inputs.organization_id !== undefined) body.organization_id = ctx.inputs.organization_id;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    if (ctx.inputs.value_amount !== undefined) {
      body.value = {
        amount: ctx.inputs.value_amount,
        currency: ctx.inputs.value_currency ?? 'USD',
      };
    }
    if (ctx.inputs.expected_close_date) body.expected_close_date = ctx.inputs.expected_close_date;
    const labels = splitNums(ctx.inputs.label_ids);
    if (labels.length) body.label_ids = labels;
    if (ctx.inputs.is_archived !== undefined) body.is_archived = ctx.inputs.is_archived;
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V1}/leads/${ctx.inputs.id}`,
      'PATCH',
      body,
      'update lead',
    );
  },
});

export const getLead = makeGetById({
  key: 'get_lead',
  displayName: 'Get Lead',
  title: 'Lead',
  urlFor: (id) => `${V1}/leads/${id}`,
  idLoader: loadLeads,
  idIsString: true,
});

export const findLead = defineUnit({
  key: 'find_lead',
  displayName: 'Find Lead',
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
      `${V2}/leads/search?${params.toString()}`,
      'find lead',
    );
  },
});

export const listLeads = defineUnit({
  key: 'list_leads',
  displayName: 'List Leads',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    limit: z.number().int().min(1).max(500).default(50),
    archived_status: z.enum(['archived', 'not_archived', 'all']).default('not_archived'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({
      limit: String(ctx.inputs.limit),
      archived_status: ctx.inputs.archived_status,
    });
    return getJson(ctx.fetch, ctx.connection, `${V1}/leads?${params.toString()}`, 'list leads');
  },
});

// ─── Products ──────────────────────────────────────────────────────────────

export const createProduct = defineUnit({
  key: 'create_product',
  displayName: 'Create Product',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string(),
    code: z.string().optional(),
    unit: z.string().optional(),
    tax: z.number().optional(),
    price: z.number().optional().meta({ title: 'Price' }),
    currency: z.string().default('USD'),
    cost: z.number().optional(),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
  }),
  outputs: writeOutput,
  loadOptions: { owner_id: loadUsers },
  run: async (ctx) => {
    const body: Record<string, unknown> = { name: ctx.inputs.name };
    if (ctx.inputs.code) body.code = ctx.inputs.code;
    if (ctx.inputs.unit) body.unit = ctx.inputs.unit;
    if (ctx.inputs.tax !== undefined) body.tax = ctx.inputs.tax;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    if (ctx.inputs.price !== undefined) {
      const price: Record<string, unknown> = {
        price: ctx.inputs.price,
        currency: ctx.inputs.currency,
      };
      if (ctx.inputs.cost !== undefined) price.cost = ctx.inputs.cost;
      body.prices = [price];
    }
    return sendJson(ctx.fetch, ctx.connection, `${V2}/products`, 'POST', body, 'create product');
  },
});

export const updateProduct = defineUnit({
  key: 'update_product',
  displayName: 'Update Product',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.number().meta({ title: 'Product' }),
    name: z.string().optional(),
    code: z.string().optional(),
    unit: z.string().optional(),
    tax: z.number().optional(),
    price: z.number().optional().meta({ title: 'Price' }),
    currency: z.string().default('USD'),
    cost: z.number().optional(),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
  }),
  outputs: writeOutput,
  loadOptions: { id: loadProducts, owner_id: loadUsers },
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.name) body.name = ctx.inputs.name;
    if (ctx.inputs.code) body.code = ctx.inputs.code;
    if (ctx.inputs.unit) body.unit = ctx.inputs.unit;
    if (ctx.inputs.tax !== undefined) body.tax = ctx.inputs.tax;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    if (ctx.inputs.price !== undefined) {
      const price: Record<string, unknown> = {
        price: ctx.inputs.price,
        currency: ctx.inputs.currency,
      };
      if (ctx.inputs.cost !== undefined) price.cost = ctx.inputs.cost;
      body.prices = [price];
    }
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/products/${ctx.inputs.id}`,
      'PATCH',
      body,
      'update product',
    );
  },
});

export const getProduct = makeGetById({
  key: 'get_product',
  displayName: 'Get Product',
  title: 'Product',
  urlFor: (id) => `${V2}/products/${id}`,
  idLoader: loadProducts,
});

export const findProduct = defineUnit({
  key: 'find_product',
  displayName: 'Find Product',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    term: z.string().min(2).describe('Search term (min 2 chars) — name, code, or custom field.'),
    exact_match: z.boolean().default(false),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const params = new URLSearchParams({ term: ctx.inputs.term });
    if (ctx.inputs.exact_match) params.set('exact_match', 'true');
    return getJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/products/search?${params.toString()}`,
      'find product',
    );
  },
});

export const addProductToDeal = defineUnit({
  key: 'add_product_to_deal',
  displayName: 'Add Product to Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    deal_id: z.number().meta({ title: 'Deal' }),
    product_id: z.number().meta({ title: 'Product' }),
    item_price: z.number().meta({ title: 'Item Price' }),
    quantity: z.number().default(1),
    discount: z.number().optional(),
    tax: z.number().optional(),
    comments: z.string().optional(),
  }),
  outputs: writeOutput,
  loadOptions: { deal_id: loadDeals, product_id: loadProducts },
  run: async (ctx) => {
    const body: Record<string, unknown> = {
      product_id: ctx.inputs.product_id,
      item_price: ctx.inputs.item_price,
      quantity: ctx.inputs.quantity,
    };
    if (ctx.inputs.discount !== undefined) body.discount = ctx.inputs.discount;
    if (ctx.inputs.tax !== undefined) body.tax = ctx.inputs.tax;
    if (ctx.inputs.comments) body.comments = ctx.inputs.comments;
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/deals/${ctx.inputs.deal_id}/products`,
      'POST',
      body,
      'add product to deal',
    );
  },
});

// ─── Projects ──────────────────────────────────────────────────────────────

export const createProject = defineUnit({
  key: 'create_project',
  displayName: 'Create Project',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    title: z.string(),
    description: z.string().optional(),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    board_id: z.number().optional().meta({ title: 'Board' }),
    phase_id: z.number().optional().meta({ title: 'Phase' }),
    start_date: z.string().optional().describe('YYYY-MM-DD'),
    end_date: z.string().optional().describe('YYYY-MM-DD'),
    deal_ids: z
      .string()
      .optional()
      .meta({ title: 'Deal IDs', description: 'Comma-separated deal IDs.' }),
    org_ids: z
      .string()
      .optional()
      .meta({ title: 'Organization IDs', description: 'Comma-separated org IDs.' }),
    person_ids: z
      .string()
      .optional()
      .meta({ title: 'Person IDs', description: 'Comma-separated person IDs.' }),
  }),
  outputs: writeOutput,
  loadOptions: { owner_id: loadUsers },
  run: async (ctx) => {
    const body: Record<string, unknown> = { title: ctx.inputs.title };
    if (ctx.inputs.description) body.description = ctx.inputs.description;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    if (ctx.inputs.board_id !== undefined) body.board_id = ctx.inputs.board_id;
    if (ctx.inputs.phase_id !== undefined) body.phase_id = ctx.inputs.phase_id;
    if (ctx.inputs.start_date) body.start_date = ctx.inputs.start_date;
    if (ctx.inputs.end_date) body.end_date = ctx.inputs.end_date;
    const dealIds = splitNums(ctx.inputs.deal_ids);
    if (dealIds.length) body.deal_ids = dealIds;
    const orgIds = splitNums(ctx.inputs.org_ids);
    if (orgIds.length) body.org_ids = orgIds;
    const personIds = splitNums(ctx.inputs.person_ids);
    if (personIds.length) body.person_ids = personIds;
    return sendJson(ctx.fetch, ctx.connection, `${V2}/projects`, 'POST', body, 'create project');
  },
});

export const updateProject = defineUnit({
  key: 'update_project',
  displayName: 'Update Project',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.number().meta({ title: 'Project' }),
    title: z.string().optional(),
    description: z.string().optional(),
    status: z.string().optional(),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
    start_date: z.string().optional().describe('YYYY-MM-DD'),
    end_date: z.string().optional().describe('YYYY-MM-DD'),
  }),
  outputs: writeOutput,
  loadOptions: { id: loadProjects, owner_id: loadUsers },
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.title) body.title = ctx.inputs.title;
    if (ctx.inputs.description) body.description = ctx.inputs.description;
    if (ctx.inputs.status) body.status = ctx.inputs.status;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    if (ctx.inputs.start_date) body.start_date = ctx.inputs.start_date;
    if (ctx.inputs.end_date) body.end_date = ctx.inputs.end_date;
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/projects/${ctx.inputs.id}`,
      'PATCH',
      body,
      'update project',
    );
  },
});

export const getProject = makeGetById({
  key: 'get_project',
  displayName: 'Get Project',
  title: 'Project',
  urlFor: (id) => `${V2}/projects/${id}`,
  idLoader: loadProjects,
});

// ─── Activities (update / get / list) ────────────────────────────────────────

export const updateActivity = defineUnit({
  key: 'update_activity',
  displayName: 'Update Activity',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    id: z.number().meta({ title: 'Activity' }),
    subject: z.string().optional(),
    type: z.string().optional().meta({ title: 'Activity Type' }),
    due_date: z.string().optional().describe('YYYY-MM-DD'),
    due_time: z.string().optional().describe('HH:MM'),
    duration: z.string().optional().describe('HH:MM'),
    deal_id: z.number().optional().meta({ title: 'Deal' }),
    person_id: z.number().optional().meta({ title: 'Person' }),
    org_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Assigned To' }),
    note: z.string().optional(),
    done: z.boolean().optional(),
  }),
  outputs: writeOutput,
  loadOptions: {
    id: loadActivities,
    type: loadActivityTypes,
    deal_id: loadDeals,
    person_id: loadPersons,
    org_id: loadOrgs,
    owner_id: loadUsers,
  },
  run: async (ctx) => {
    const body: Record<string, unknown> = {};
    if (ctx.inputs.subject) body.subject = ctx.inputs.subject;
    if (ctx.inputs.type) body.type = ctx.inputs.type;
    if (ctx.inputs.due_date) body.due_date = ctx.inputs.due_date;
    if (ctx.inputs.due_time) body.due_time = ctx.inputs.due_time;
    if (ctx.inputs.duration) body.duration = ctx.inputs.duration;
    if (ctx.inputs.deal_id !== undefined) body.deal_id = ctx.inputs.deal_id;
    if (ctx.inputs.person_id !== undefined) body.person_id = ctx.inputs.person_id;
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    if (ctx.inputs.note) body.note = ctx.inputs.note;
    if (ctx.inputs.done !== undefined) body.done = ctx.inputs.done;
    return sendJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/activities/${ctx.inputs.id}`,
      'PATCH',
      body,
      'update activity',
    );
  },
});

export const getActivity = makeGetById({
  key: 'get_activity',
  displayName: 'Get Activity',
  title: 'Activity',
  urlFor: (id) => `${V2}/activities/${id}`,
  idLoader: loadActivities,
});

export const listActivities = defineUnit({
  key: 'list_activities',
  displayName: 'Find Activities',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    limit: z.number().int().min(1).max(500).default(50),
    done: z.boolean().optional().describe('Filter by completion state.'),
    deal_id: z.number().optional().meta({ title: 'Deal' }),
    person_id: z.number().optional().meta({ title: 'Person' }),
    org_id: z.number().optional().meta({ title: 'Organization' }),
  }),
  outputs: z.unknown(),
  loadOptions: { deal_id: loadDeals, person_id: loadPersons, org_id: loadOrgs },
  run: async (ctx) => {
    const params = new URLSearchParams({ limit: String(ctx.inputs.limit) });
    if (ctx.inputs.done !== undefined) params.set('done', ctx.inputs.done ? 'true' : 'false');
    if (ctx.inputs.deal_id !== undefined) params.set('deal_id', String(ctx.inputs.deal_id));
    if (ctx.inputs.person_id !== undefined) params.set('person_id', String(ctx.inputs.person_id));
    if (ctx.inputs.org_id !== undefined) params.set('org_id', String(ctx.inputs.org_id));
    return getJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/activities?${params.toString()}`,
      'list activities',
    );
  },
});

// ─── Followers, note comments, deal labels ───────────────────────────────────

export const addPersonFollower = defineUnit({
  key: 'add_person_follower',
  displayName: 'Add Follower to Person',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    person_id: z.number().meta({ title: 'Person' }),
    user_id: z.number().meta({ title: 'User' }),
  }),
  outputs: writeOutput,
  loadOptions: { person_id: loadPersons, user_id: loadUsers },
  run: async (ctx) =>
    sendJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/persons/${ctx.inputs.person_id}/followers`,
      'POST',
      { user_id: ctx.inputs.user_id },
      'add person follower',
    ),
});

export const addOrgFollower = defineUnit({
  key: 'add_org_follower',
  displayName: 'Add Follower to Organization',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    org_id: z.number().meta({ title: 'Organization' }),
    user_id: z.number().meta({ title: 'User' }),
  }),
  outputs: writeOutput,
  loadOptions: { org_id: loadOrgs, user_id: loadUsers },
  run: async (ctx) =>
    sendJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/organizations/${ctx.inputs.org_id}/followers`,
      'POST',
      { user_id: ctx.inputs.user_id },
      'add organization follower',
    ),
});

export const addNoteComment = defineUnit({
  key: 'add_note_comment',
  displayName: 'Add Comment to Note',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    note_id: z.number().meta({ title: 'Note ID' }),
    content: z.string().describe('Comment content (supports HTML).'),
  }),
  outputs: writeOutput,
  run: async (ctx) =>
    sendJson(
      ctx.fetch,
      ctx.connection,
      `${V1}/notes/${ctx.inputs.note_id}/comments`,
      'POST',
      { content: ctx.inputs.content },
      'add note comment',
    ),
});

export const setDealLabels = defineUnit({
  key: 'set_deal_labels',
  displayName: 'Set Deal Labels',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    deal_id: z.number().meta({ title: 'Deal' }),
    label_ids: z.string().meta({
      title: 'Labels',
      description: 'Comma-separated label IDs (replaces the deal’s current labels).',
    }),
  }),
  outputs: writeOutput,
  loadOptions: { deal_id: loadDeals, label_ids: loadDealLabels },
  run: async (ctx) =>
    sendJson(
      ctx.fetch,
      ctx.connection,
      `${V2}/deals/${ctx.inputs.deal_id}`,
      'PATCH',
      { label_ids: splitNums(ctx.inputs.label_ids) },
      'set deal labels',
    ),
});

// ─── Get-by-id searches (deal / person / organization / note) ────────────────

export const getDeal = makeGetById({
  key: 'get_deal',
  displayName: 'Get Deal',
  title: 'Deal',
  urlFor: (id) => `${V2}/deals/${id}`,
  idLoader: loadDeals,
});

export const getPerson = makeGetById({
  key: 'get_person',
  displayName: 'Get Person',
  title: 'Person',
  urlFor: (id) => `${V2}/persons/${id}`,
  idLoader: loadPersons,
});

export const getOrganization = makeGetById({
  key: 'get_organization',
  displayName: 'Get Organization',
  title: 'Organization',
  urlFor: (id) => `${V2}/organizations/${id}`,
  idLoader: loadOrgs,
});

export const getNote = makeGetById({
  key: 'get_note',
  displayName: 'Get Note',
  title: 'Note ID',
  urlFor: (id) => `${V1}/notes/${id}`,
});

// ─── Find-or-create composites ───────────────────────────────────────────────

export const findOrCreatePerson = defineUnit({
  key: 'find_or_create_person',
  displayName: 'Find or Create Person',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string().describe('Searched by name; used as the name when creating.'),
    email: z.string().email().optional(),
    phone: z.string().optional(),
    org_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
  }),
  outputs: writeOutput,
  loadOptions: { org_id: loadOrgs, owner_id: loadUsers },
  run: async (ctx) => {
    const params = new URLSearchParams({
      term: ctx.inputs.name,
      exact_match: 'true',
      fields: 'name',
    });
    const search = await getJson<{ data?: { items?: { item?: Record<string, unknown> }[] } }>(
      ctx.fetch,
      ctx.connection,
      `${V2}/persons/search?${params.toString()}`,
      'find person',
    );
    const found = firstSearchItem(search);
    if (found) return { success: true, found: true, created: false, data: found };

    const body: Record<string, unknown> = { name: ctx.inputs.name };
    if (ctx.inputs.email) body.email = [{ value: ctx.inputs.email, primary: true, label: 'work' }];
    if (ctx.inputs.phone) body.phone = [{ value: ctx.inputs.phone, primary: true, label: 'work' }];
    if (ctx.inputs.org_id !== undefined) body.org_id = ctx.inputs.org_id;
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    const created = await sendJson<{ data?: unknown }>(
      ctx.fetch,
      ctx.connection,
      `${V1}/persons`,
      'POST',
      body,
      'create person',
    );
    return { success: true, found: false, created: true, data: created.data };
  },
});

export const findOrCreateOrganization = defineUnit({
  key: 'find_or_create_organization',
  displayName: 'Find or Create Organization',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string().describe('Searched by name; used as the name when creating.'),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
  }),
  outputs: writeOutput,
  loadOptions: { owner_id: loadUsers },
  run: async (ctx) => {
    const params = new URLSearchParams({
      term: ctx.inputs.name,
      exact_match: 'true',
      fields: 'name',
    });
    const search = await getJson<{ data?: { items?: { item?: Record<string, unknown> }[] } }>(
      ctx.fetch,
      ctx.connection,
      `${V2}/organizations/search?${params.toString()}`,
      'find organization',
    );
    const found = firstSearchItem(search);
    if (found) return { success: true, found: true, created: false, data: found };

    const body: Record<string, unknown> = { name: ctx.inputs.name };
    if (ctx.inputs.owner_id !== undefined) body.owner_id = ctx.inputs.owner_id;
    const created = await sendJson<{ data?: unknown }>(
      ctx.fetch,
      ctx.connection,
      `${V1}/organizations`,
      'POST',
      body,
      'create organization',
    );
    return { success: true, found: false, created: true, data: created.data };
  },
});

export const findOrCreateDeal = defineUnit({
  key: 'find_or_create_deal',
  displayName: 'Find or Create Deal',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    title: z.string().describe('Searched by title; used as the title when creating.'),
    value: z.number().optional(),
    currency: z.string().default('USD'),
    pipeline_id: z.number().optional().meta({ title: 'Pipeline' }),
    stage_id: z.number().optional().meta({ title: 'Stage' }),
    person_id: z.number().optional().meta({ title: 'Person' }),
    org_id: z.number().optional().meta({ title: 'Organization' }),
    owner_id: z.number().optional().meta({ title: 'Owner' }),
  }),
  outputs: writeOutput,
  loadOptions: {
    pipeline_id: loadPipelines,
    stage_id: loadStages,
    person_id: loadPersons,
    org_id: loadOrgs,
    owner_id: loadUsers,
  },
  run: async (ctx) => {
    const params = new URLSearchParams({
      term: ctx.inputs.title,
      exact_match: 'true',
      fields: 'title',
    });
    const search = await getJson<{ data?: { items?: { item?: Record<string, unknown> }[] } }>(
      ctx.fetch,
      ctx.connection,
      `${V2}/deals/search?${params.toString()}`,
      'find deal',
    );
    const found = firstSearchItem(search);
    if (found) return { success: true, found: true, created: false, data: found };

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
    const created = await sendJson<{ data?: unknown }>(
      ctx.fetch,
      ctx.connection,
      `${V1}/deals`,
      'POST',
      body,
      'create deal',
    );
    return { success: true, found: false, created: true, data: created.data };
  },
});

export const pipedriveUnits = [
  // Deals
  createDeal,
  updateDeal,
  listDeals,
  findDeal,
  getDeal,
  setDealLabels,
  addDealFollower,
  addProductToDeal,
  // Persons
  createPerson,
  updatePerson,
  findPerson,
  getPerson,
  addPersonFollower,
  // Organizations
  createOrganization,
  updateOrganization,
  findOrganization,
  getOrganization,
  addOrgFollower,
  // Activities
  createActivity,
  updateActivity,
  getActivity,
  listActivities,
  // Leads
  createLead,
  updateLead,
  getLead,
  findLead,
  listLeads,
  // Products
  createProduct,
  updateProduct,
  getProduct,
  findProduct,
  // Projects
  createProject,
  updateProject,
  getProject,
  // Notes
  createNote,
  getNote,
  addNoteComment,
  // Find-or-create
  findOrCreatePerson,
  findOrCreateOrganization,
  findOrCreateDeal,
] as const;
