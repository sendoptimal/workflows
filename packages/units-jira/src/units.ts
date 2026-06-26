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
  jiraUpload,
  loadAssignees,
  loadBoards,
  loadIssueTypes,
  loadLinkTypes,
  loadPriorities,
  loadProjects,
  loadSprints,
  loadTransitions,
  loadUsers,
  resolveCloudId,
} from './jira.js';

/**
 * Build a `multipart/form-data` body with a single `file` part (Jira's
 * attachments endpoint). Returns the bytes + the matching Content-Type. Exported
 * for testing.
 */
export function buildMultipart(
  filename: string,
  bytes: Uint8Array,
): { body: Uint8Array; contentType: string } {
  const boundary = `----workflowsBoundary${Date.now().toString(16)}`;
  const enc = new TextEncoder();
  const safeName = filename.replace(/["\r\n]/g, '');
  const head = enc.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head, 0);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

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
    transition: z.string().meta({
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
    jql: z.string().meta({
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

export const addWatcher = defineUnit({
  key: 'add_watcher',
  displayName: 'Add Watcher',
  description: 'Add a user as a watcher on an issue.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    issueKey: z.string().meta({ title: 'Issue Key', description: 'e.g. ENG-123.' }),
    accountId: z.string().meta({
      title: 'User',
      description: 'The user to add as a watcher (account id).',
    }),
  }),
  outputs: z.object({ ok: z.boolean(), key: z.string() }),
  loadOptions: { accountId: loadUsers },
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    // The watchers endpoint takes the accountId as a bare JSON string body.
    await jiraApi(
      ctx,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(ctx.inputs.issueKey)}/watchers`,
      {
        method: 'POST',
        body: ctx.inputs.accountId,
      },
    );
    return { ok: true, key: ctx.inputs.issueKey };
  },
});

export const addAttachment = defineUnit({
  key: 'add_attachment',
  displayName: 'Attach File to Issue',
  description: 'Attach a file to an issue. Provide text content, or base64 for binary files.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    issueKey: z.string().meta({ title: 'Issue Key', description: 'e.g. ENG-123.' }),
    filename: z.string().min(1).meta({
      title: 'File Name',
      description: 'Name for the attached file, e.g. report.csv.',
    }),
    content: z.string().meta({
      title: 'Content',
      description: 'The file contents (plain text, or base64 if "Base64" is on).',
    }),
    is_base64: z.boolean().default(false).meta({
      title: 'Base64',
      description: 'Turn on if Content is base64-encoded binary data.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    const bytes = ctx.inputs.is_base64
      ? new Uint8Array(Buffer.from(ctx.inputs.content, 'base64'))
      : new TextEncoder().encode(ctx.inputs.content);
    const { body, contentType } = buildMultipart(ctx.inputs.filename, bytes);
    const res = await jiraUpload(
      ctx,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(ctx.inputs.issueKey)}/attachments`,
      body,
      contentType,
    );
    return res.json();
  },
});

export const logWork = defineUnit({
  key: 'log_work',
  displayName: 'Log Work',
  description: 'Add a worklog entry to an issue.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    issueKey: z.string().meta({ title: 'Issue Key', description: 'e.g. ENG-123.' }),
    timeSpent: z.string().meta({
      title: 'Time Spent',
      description: 'Jira duration, e.g. "3h 30m", "1d", "45m".',
    }),
    comment: z.string().optional().meta({
      title: 'Comment',
      description: 'Optional worklog note (plain text). Supports {{ steps.… }}.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    const body: Record<string, unknown> = { timeSpent: ctx.inputs.timeSpent };
    if (ctx.inputs.comment) body.comment = toADF(ctx.inputs.comment);
    const res = await jiraApi(
      ctx,
      cloudId,
      `/rest/api/3/issue/${encodeURIComponent(ctx.inputs.issueKey)}/worklog`,
      { method: 'POST', body },
    );
    return res.json();
  },
});

export const createSprint = defineUnit({
  key: 'create_sprint',
  displayName: 'Create Sprint',
  description: 'Create a sprint on a board (Jira Software / Agile).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    board: z.string().meta({ title: 'Board', description: 'The board to create the sprint on.' }),
    name: z.string().meta({ title: 'Sprint Name' }),
    goal: z.string().optional().meta({ title: 'Goal', description: 'Optional sprint goal.' }),
    startDate: z.string().optional().meta({
      title: 'Start Date',
      description: 'Optional ISO 8601 start, e.g. 2026-01-01T00:00:00.000Z.',
    }),
    endDate: z.string().optional().meta({
      title: 'End Date',
      description: 'Optional ISO 8601 end.',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { board: loadBoards },
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    const body: Record<string, unknown> = {
      name: ctx.inputs.name,
      originBoardId: Number(ctx.inputs.board),
    };
    if (ctx.inputs.goal) body.goal = ctx.inputs.goal;
    if (ctx.inputs.startDate) body.startDate = ctx.inputs.startDate;
    if (ctx.inputs.endDate) body.endDate = ctx.inputs.endDate;
    const res = await jiraApi(ctx, cloudId, '/rest/agile/1.0/sprint', { method: 'POST', body });
    return res.json();
  },
});

export const findUser = defineUnit({
  key: 'find_user',
  displayName: 'Find User',
  description: 'Search Jira users by name or email.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    query: z.string().min(1).meta({
      title: 'Query',
      description: 'A name or email fragment to search for.',
    }),
    maxResults: z.number().int().min(1).max(100).default(50).meta({ title: 'Max Results' }),
  }),
  outputs: z.object({
    users: z.array(
      z.object({
        account_id: z.string(),
        display_name: z.string(),
        email: z.string(),
        active: z.boolean(),
      }),
    ),
  }),
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    const res = await jiraApi(ctx, cloudId, '/rest/api/3/user/search', {
      query: { query: ctx.inputs.query, maxResults: String(ctx.inputs.maxResults) },
    });
    const body =
      await res.json<
        { accountId?: string; displayName?: string; emailAddress?: string; active?: boolean }[]
      >();
    return {
      users: (body ?? []).map((u) => ({
        account_id: u.accountId ?? '',
        display_name: u.displayName ?? '',
        email: u.emailAddress ?? '',
        active: u.active !== false,
      })),
    };
  },
});

export const findProject = defineUnit({
  key: 'find_project',
  displayName: 'Find Project',
  description: 'Search Jira projects by name or key.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    query: z.string().optional().meta({
      title: 'Query',
      description: 'Optional name/key fragment to filter projects.',
    }),
    maxResults: z.number().int().min(1).max(100).default(50).meta({ title: 'Max Results' }),
  }),
  outputs: z.object({
    projects: z.array(
      z.object({
        id: z.string(),
        key: z.string(),
        name: z.string(),
        project_type: z.string(),
      }),
    ),
  }),
  run: async (ctx) => {
    const cloudId = await resolveCloudId(ctx);
    const query: Record<string, string> = { maxResults: String(ctx.inputs.maxResults) };
    if (ctx.inputs.query) query.query = ctx.inputs.query;
    const res = await jiraApi(ctx, cloudId, '/rest/api/3/project/search', { query });
    const body = await res.json<{
      values?: { id?: string; key?: string; name?: string; projectTypeKey?: string }[];
    }>();
    return {
      projects: (body.values ?? []).map((p) => ({
        id: p.id ?? '',
        key: p.key ?? '',
        name: p.name ?? '',
        project_type: p.projectTypeKey ?? '',
      })),
    };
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
  addWatcher,
  addAttachment,
  logWork,
  createSprint,
  findUser,
  findProject,
] as const;
