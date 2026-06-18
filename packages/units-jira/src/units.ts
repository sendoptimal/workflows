/**
 * Jira Cloud actions. Rich-text fields (description, comment body) are converted
 * to ADF via `toADF`. Every call resolves the site cloudId first.
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { toADF } from './adf.js';
import { ISSUE_FIELDS, flattenIssue, issueSchema, type RawIssue } from './issue.js';
import {
  fetchSite,
  jiraApi,
  loadAssignees,
  loadBoards,
  loadIssueTypes,
  loadLinkTypes,
  loadPriorities,
  loadProjects,
  loadSprints,
  loadTransitions,
  resolveCloudId,
} from './jira.js';

// Plain text gets a real expression input in the builder; the optional raw-ADF
// field is the advanced escape hatch (it renders as a JSON editor and wins).
const descriptionField = z.string().optional().meta({
  title: 'Description',
  description: 'Plain text. Supports {{ steps.… }} expressions.',
});
const descriptionAdfField = z.record(z.string(), z.unknown()).optional().meta({
  title: 'Description (raw ADF)',
  description: 'Advanced: raw Atlassian Document Format JSON. Overrides Description when set.',
});

/** Build the Jira `fields` object shared by create/update. */
function buildFields(input: {
  summary?: string;
  description?: string;
  descriptionAdf?: Record<string, unknown>;
  assignee?: string;
  priority?: string;
  labels?: string[];
}): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (input.summary !== undefined) fields.summary = input.summary;
  const desc = input.descriptionAdf ?? input.description;
  if (desc !== undefined && desc !== '') fields.description = toADF(desc);
  if (input.assignee) fields.assignee = { accountId: input.assignee };
  if (input.priority) fields.priority = { id: input.priority };
  if (input.labels && input.labels.length > 0) fields.labels = input.labels;
  return fields;
}

export const createIssue = defineUnit({
  key: 'create_issue',
  displayName: 'Create Issue',
  description: 'Create a Jira issue. Description is formatted as ADF.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    project: z.string().meta({ title: 'Project', description: 'Project key, e.g. ENG.' }),
    issueType: z.string().meta({ title: 'Issue Type' }),
    summary: z.string().meta({ title: 'Summary' }),
    description: descriptionField,
    descriptionAdf: descriptionAdfField,
    assignee: z.string().optional().meta({ title: 'Assignee' }),
    priority: z.string().optional().meta({ title: 'Priority' }),
    labels: z.array(z.string()).optional().meta({ title: 'Labels' }),
    parent: z.string().optional().meta({
      title: 'Parent Issue',
      description: 'For subtasks: the parent issue key, e.g. ENG-100.',
    }),
  }),
  outputs: z.object({ id: z.string(), key: z.string(), self: z.string() }),
  loadOptions: {
    project: loadProjects,
    issueType: loadIssueTypes,
    assignee: loadAssignees,
    priority: loadPriorities,
  },
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    const fields: Record<string, unknown> = {
      project: { key: ctx.inputs.project },
      issuetype: { id: ctx.inputs.issueType },
      ...buildFields(ctx.inputs),
    };
    if (ctx.inputs.parent) fields.parent = { key: ctx.inputs.parent };
    const res = await jiraApi(ctx, cloudId, '/rest/api/3/issue', {
      method: 'POST',
      body: { fields },
    });
    return res.json<{ id: string; key: string; self: string }>();
  },
});

export const updateIssue = defineUnit({
  key: 'update_issue',
  displayName: 'Update Issue',
  description: 'Edit fields on an existing Jira issue.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    issueKey: z.string().meta({ title: 'Issue Key', description: 'e.g. ENG-123.' }),
    summary: z.string().optional().meta({ title: 'Summary' }),
    description: descriptionField,
    descriptionAdf: descriptionAdfField,
    assignee: z.string().optional().meta({ title: 'Assignee' }),
    priority: z.string().optional().meta({ title: 'Priority' }),
    labels: z.array(z.string()).optional().meta({ title: 'Labels' }),
  }),
  outputs: z.object({ ok: z.boolean(), key: z.string() }),
  loadOptions: { assignee: loadAssignees, priority: loadPriorities },
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    const fields = buildFields(ctx.inputs);
    if (Object.keys(fields).length === 0) {
      throw new Error('Provide at least one field to update.');
    }
    // PUT returns 204 No Content on success.
    await jiraApi(ctx, cloudId, `/rest/api/3/issue/${encodeURIComponent(ctx.inputs.issueKey)}`, {
      method: 'PUT',
      body: { fields },
    });
    return { ok: true, key: ctx.inputs.issueKey };
  },
});

export const transitionIssue = defineUnit({
  key: 'transition_issue',
  displayName: 'Transition Issue',
  description: 'Move an issue to another workflow status.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    issueKey: z.string().meta({ title: 'Issue Key', description: 'e.g. ENG-123.' }),
    transition: z
      .string()
      .meta({
        title: 'Transition',
        description: 'Transition id (depends on the issue’s current status).',
      }),
  }),
  outputs: z.object({ ok: z.boolean(), key: z.string() }),
  loadOptions: { transition: loadTransitions },
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    await jiraApi(
      ctx,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(ctx.inputs.issueKey)}/transitions`,
      {
        method: 'POST',
        body: { transition: { id: ctx.inputs.transition } },
      },
    );
    return { ok: true, key: ctx.inputs.issueKey };
  },
});

export const addComment = defineUnit({
  key: 'add_comment',
  displayName: 'Add Comment',
  description: 'Add a comment to an issue. Body is formatted as ADF.',
  category: 'communication',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    issueKey: z.string().meta({ title: 'Issue Key', description: 'e.g. ENG-123.' }),
    body: z
      .string()
      .meta({ title: 'Comment', description: 'Plain text. Supports {{ steps.… }} expressions.' }),
    bodyAdf: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Comment (raw ADF)',
      description: 'Advanced: raw ADF JSON. Overrides Comment when set.',
    }),
  }),
  outputs: z.object({ id: z.string(), self: z.string() }),
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    const res = await jiraApi(
      ctx,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(ctx.inputs.issueKey)}/comment`,
      {
        method: 'POST',
        body: { body: toADF(ctx.inputs.bodyAdf ?? ctx.inputs.body) },
      },
    );
    return res.json<{ id: string; self: string }>();
  },
});

export const assignIssue = defineUnit({
  key: 'assign_issue',
  displayName: 'Assign Issue',
  description: 'Set the assignee of an issue.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    issueKey: z.string().meta({ title: 'Issue Key', description: 'e.g. ENG-123.' }),
    assignee: z
      .string()
      .meta({ title: 'Assignee', description: 'Account id (or empty string to unassign).' }),
  }),
  outputs: z.object({ ok: z.boolean(), key: z.string() }),
  loadOptions: { assignee: loadAssignees },
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    // accountId: null unassigns; "-1" sets the project default assignee.
    const accountId = ctx.inputs.assignee === '' ? null : ctx.inputs.assignee;
    await jiraApi(
      ctx,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(ctx.inputs.issueKey)}/assignee`,
      {
        method: 'PUT',
        body: { accountId },
      },
    );
    return { ok: true, key: ctx.inputs.issueKey };
  },
});

export const createIssueLink = defineUnit({
  key: 'create_issue_link',
  displayName: 'Link Issues',
  description: 'Create a link between two issues, e.g. "blocks" / "is blocked by".',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    inwardKey: z
      .string()
      .meta({ title: 'Inward Issue', description: 'e.g. ENG-1 (the "is blocked by" side).' }),
    outwardKey: z
      .string()
      .meta({ title: 'Outward Issue', description: 'e.g. ENG-2 (the "blocks" side).' }),
    linkType: z
      .string()
      .meta({ title: 'Link Type', description: 'Link type name, e.g. "Blocks".' }),
  }),
  outputs: z.object({ ok: z.boolean() }),
  loadOptions: { linkType: loadLinkTypes },
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    // POST /issueLink returns 201 with no body.
    await jiraApi(ctx, cloudId, '/rest/api/3/issueLink', {
      method: 'POST',
      body: {
        type: { name: ctx.inputs.linkType },
        inwardIssue: { key: ctx.inputs.inwardKey },
        outwardIssue: { key: ctx.inputs.outwardKey },
      },
    });
    return { ok: true };
  },
});

export const addToSprint = defineUnit({
  key: 'add_to_sprint',
  displayName: 'Add Issues to Sprint',
  description: 'Move one or more issues into a sprint (Jira Software / Agile).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    board: z.string().meta({ title: 'Board', description: 'Board to pick the sprint from.' }),
    sprint: z.string().meta({ title: 'Sprint', description: 'Target sprint.' }),
    issueKeys: z.array(z.string()).min(1).max(50).meta({
      title: 'Issue Keys',
      description: 'Up to 50 issue keys, e.g. ENG-1, ENG-2.',
    }),
  }),
  outputs: z.object({ ok: z.boolean(), count: z.number() }),
  loadOptions: { board: loadBoards, sprint: loadSprints },
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    // POST /rest/agile/1.0/sprint/{sprintId}/issue returns 204.
    await jiraApi(
      ctx,
      cloudId,
      `/rest/agile/1.0/sprint/${encodeURIComponent(ctx.inputs.sprint)}/issue`,
      {
        method: 'POST',
        body: { issues: ctx.inputs.issueKeys },
      },
    );
    return { ok: true, count: ctx.inputs.issueKeys.length };
  },
});

export const getIssue = defineUnit({
  key: 'get_issue',
  displayName: 'Get Issue',
  description: 'Look up a single issue by key and return its details (friendly fields).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    issueKey: z.string().meta({ title: 'Issue Key', description: 'e.g. ENG-123.' }),
  }),
  outputs: issueSchema,
  run: async (ctx) => {
    const { cloudId, siteUrl } = await fetchSite(ctx);
    const res = await jiraApi(
      ctx,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(ctx.inputs.issueKey)}`,
      {
        query: { fields: ISSUE_FIELDS.join(',') },
      },
    );
    return flattenIssue(await res.json<RawIssue>(), siteUrl);
  },
});

export const findIssues = defineUnit({
  key: 'find_issues',
  displayName: 'Find Issues (JQL)',
  description: 'Search issues with JQL; returns matching issues as friendly fields.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    jql: z
      .string()
      .meta({
        title: 'JQL',
        description: 'e.g. project = ENG AND status = "To Do" ORDER BY created DESC',
      }),
    maxResults: z.number().int().min(1).max(100).default(50).meta({ title: 'Max Results' }),
  }),
  outputs: z.object({
    issues: z.array(issueSchema),
    nextPageToken: z.string().optional(),
  }),
  run: async (ctx) => {
    // Enhanced search: POST /rest/api/3/search/jql with token-based pagination
    // (the legacy GET /search + startAt was removed by Oct 2025).
    const { cloudId, siteUrl } = await fetchSite(ctx);
    const res = await jiraApi(ctx, cloudId, '/rest/api/3/search/jql', {
      method: 'POST',
      body: { jql: ctx.inputs.jql, maxResults: ctx.inputs.maxResults, fields: ISSUE_FIELDS },
    });
    const body = await res.json<{ issues?: RawIssue[]; nextPageToken?: string }>();
    const issues = (body.issues ?? []).map((i) => flattenIssue(i, siteUrl));
    return { issues, ...(body.nextPageToken ? { nextPageToken: body.nextPageToken } : {}) };
  },
});

export const jiraUnits = [
  createIssue,
  updateIssue,
  transitionIssue,
  addComment,
  assignIssue,
  createIssueLink,
  addToSprint,
  getIssue,
  findIssues,
] as const;
