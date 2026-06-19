/**
 * Jira polling triggers.
 *
 * Why polling (not webhooks): Jira Cloud dynamic webhooks for OAuth 2.0 apps are
 * capped at 5 per user per tenant, expire after 30 days (need refreshing), and
 * require the callback to share the app's base URL — a poor fit for the
 * per-trigger /hooks/<publicId> model. Polling reuses the existing poller and
 * has no such limits.
 *
 * Output shape: we DON'T emit raw Jira JSON (nested objects + internal ids).
 * Issues are flattened to friendly, mostly id-free fields so the builder's data
 * picker reads cleanly (Zapier-style): `status`, `assignee`, `priority` are
 * human names, `description` is plain text. `fetchSamples` returns the SAME
 * shape from real recent issues, so the Test step shows actual data.
 *
 * Cursor: fetch the most-recent N issues for the JQL and keep a numeric
 * watermark on the parsed `created`/`updated` time (avoids JQL date-format
 * pitfalls). First poll establishes the watermark and emits nothing.
 */
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult, TriggerSampleContext } from '@ncb/sdk';
import { adfToText } from './adf.js';
import { fetchSite, jiraApi, loadProjects } from './jira.js';
import {
  ISSUE_FIELDS,
  flattenIssue,
  issueSchema,
  str,
  type Issue,
  type RawIssue,
} from './issue.js';

const issueSampleSchema = issueSchema;
type IssueSample = Issue;

const triggerInputs = z.object({
  project: z
    .string()
    .optional()
    .meta({ title: 'Project', description: 'Optional: restrict to a project.' }),
  jql: z.string().optional().meta({
    title: 'JQL filter',
    description: 'Optional extra JQL. Do not add ORDER BY — the trigger orders by recency itself.',
  }),
});

// Friendly, flattened comment — answers "who commented what, on which issue".
const commentSampleSchema = z.object({
  comment_id: z.string(),
  issue_key: z.string(),
  issue_summary: z.string(),
  url: z.string(),
  author: z.string(),
  author_email: z.string(),
  body: z.string(),
  created: z.string(),
  updated: z.string(),
});
type CommentSample = z.infer<typeof commentSampleSchema>;

const COMMENT_FIELDS = ['summary', 'comment', 'updated'];

/** Compose the search JQL from the node inputs + a recency ordering. */
function buildJql(nodeInputs: Record<string, unknown>, orderBy: 'created' | 'updated'): string {
  const clauses: string[] = [];
  const project = typeof nodeInputs.project === 'string' ? nodeInputs.project.trim() : '';
  const jql = typeof nodeInputs.jql === 'string' ? nodeInputs.jql.trim() : '';
  if (project) clauses.push(`project = "${project}"`);
  if (jql) clauses.push(`(${jql})`);
  const where = clauses.length > 0 ? `${clauses.join(' AND ')} ` : '';
  return `${where}ORDER BY ${orderBy} DESC`;
}

/** Parse a Jira date field to epoch ms; non-parseable → 0. */
function ms(value: string): number {
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

async function searchIssues(
  ctx: { connection: unknown; fetch: PollContext['fetch'] },
  jql: string,
  maxResults: number,
): Promise<IssueSample[]> {
  const { cloudId, siteUrl } = await fetchSite(ctx);
  const res = await jiraApi(ctx, cloudId, '/rest/api/3/search/jql', {
    method: 'POST',
    body: { jql, maxResults, fields: ISSUE_FIELDS },
  });
  const body = await res.json<{ issues?: RawIssue[] }>();
  return (body.issues ?? []).map((i) => flattenIssue(i, siteUrl));
}

async function pollIssues(
  ctx: PollContext,
  field: 'created' | 'updated',
): Promise<PollResult<IssueSample>> {
  // maxResults 100 (the endpoint max) to widen the per-poll window; bursts of
  // >100 between polls are still capped (no logger available in PollContext).
  const issues = await searchIssues(ctx, buildJql(ctx.nodeInputs, field), 100);
  const stamp = (i: IssueSample) => ms(field === 'created' ? i.created : i.updated);
  const maxStamp = issues.reduce((m, i) => Math.max(m, stamp(i)), 0);

  if (ctx.cursor === null) {
    return { items: [], nextCursor: String(maxStamp) };
  }
  const cursorMs = Number(ctx.cursor) || 0;
  const fresh = issues.filter((i) => stamp(i) > cursorMs).sort((a, b) => stamp(a) - stamp(b));
  return { items: fresh, nextCursor: String(Math.max(cursorMs, maxStamp)) };
}

/** Real recent issues for the builder's Test step. */
async function sampleIssues(
  ctx: TriggerSampleContext,
  field: 'created' | 'updated',
): Promise<unknown[]> {
  return searchIssues(ctx, buildJql(ctx.nodeInputs, field), 3);
}

// ─── Comments ──────────────────────────────────────────────────────────────

/** Flatten every comment on an issue into friendly comment rows. */
function flattenComments(issue: RawIssue, siteUrl: string): CommentSample[] {
  const comments = issue.fields?.comment?.comments ?? [];
  return comments.map((c) => ({
    comment_id: str(c.id),
    issue_key: issue.key,
    issue_summary: str(issue.fields?.summary),
    url: siteUrl ? `${siteUrl}/browse/${issue.key}?focusedCommentId=${str(c.id)}` : '',
    author: str(c.author?.displayName),
    author_email: str(c.author?.emailAddress),
    body: adfToText(c.body).trim(),
    created: str(c.created),
    updated: str(c.updated),
  }));
}

/** Search recently-touched issues and return all of their comments, flattened. */
async function searchComments(
  ctx: { connection: unknown; fetch: PollContext['fetch'] },
  nodeInputs: Record<string, unknown>,
  maxIssues: number,
): Promise<CommentSample[]> {
  const { cloudId, siteUrl } = await fetchSite(ctx);
  const res = await jiraApi(ctx, cloudId, '/rest/api/3/search/jql', {
    method: 'POST',
    body: { jql: buildJql(nodeInputs, 'updated'), maxResults: maxIssues, fields: COMMENT_FIELDS },
  });
  const body = await res.json<{ issues?: RawIssue[] }>();
  return (body.issues ?? []).flatMap((i) => flattenComments(i, siteUrl));
}

async function pollComments(ctx: PollContext): Promise<PollResult<CommentSample>> {
  const comments = await searchComments(ctx, ctx.nodeInputs, 50);
  const stamp = (c: CommentSample) => ms(c.created);
  const maxStamp = comments.reduce((m, c) => Math.max(m, stamp(c)), 0);
  if (ctx.cursor === null) {
    return { items: [], nextCursor: String(maxStamp) };
  }
  const cursorMs = Number(ctx.cursor) || 0;
  const fresh = comments.filter((c) => stamp(c) > cursorMs).sort((a, b) => stamp(a) - stamp(b));
  return { items: fresh, nextCursor: String(Math.max(cursorMs, maxStamp)) };
}

export const newIssue = defineTrigger<typeof issueSampleSchema>({
  key: 'new_issue',
  displayName: 'New Issue',
  description: 'Fires when an issue matching the filter is created.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: issueSampleSchema,
  inputs: triggerInputs,
  loadOptions: { project: loadProjects },
  dedupeKey: (issue) => issue.key,
  poll: (ctx) => pollIssues(ctx, 'created'),
  fetchSamples: (ctx) => sampleIssues(ctx, 'created'),
});

export const updatedIssue = defineTrigger<typeof issueSampleSchema>({
  key: 'updated_issue',
  displayName: 'Updated Issue',
  description: 'Fires when an issue matching the filter is updated.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: issueSampleSchema,
  inputs: triggerInputs,
  loadOptions: { project: loadProjects },
  // Include the updated stamp so each distinct update fires once.
  dedupeKey: (issue) => `${issue.key}:${issue.updated}`,
  poll: (ctx) => pollIssues(ctx, 'updated'),
  fetchSamples: (ctx) => sampleIssues(ctx, 'updated'),
});

export const statusChanged = defineTrigger<typeof issueSampleSchema>({
  key: 'status_changed',
  displayName: 'Issue Status Changed',
  description:
    'Fires when an issue’s status changes, reporting the new status (polling can’t show the previous status — use the webhook trigger for from→to + who changed it).',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: issueSampleSchema,
  inputs: triggerInputs,
  loadOptions: { project: loadProjects },
  // Dedupe on (issue, status): a new (key, status) pair only appears when the
  // status actually changes, so this turns the generic "updated" poll into a
  // status-change detector that fires exactly once per transition.
  dedupeKey: (issue) => `${issue.key}:${issue.status}`,
  poll: (ctx) => pollIssues(ctx, 'updated'),
  fetchSamples: (ctx) => sampleIssues(ctx, 'updated'),
});

export const newComment = defineTrigger<typeof commentSampleSchema>({
  key: 'new_comment',
  displayName: 'New Comment',
  description:
    'Fires when a comment is added to an issue matching the filter (surfaces who commented what).',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: commentSampleSchema,
  inputs: triggerInputs,
  loadOptions: { project: loadProjects },
  dedupeKey: (c) => c.comment_id,
  poll: pollComments,
  fetchSamples: (ctx) => searchComments(ctx, ctx.nodeInputs, 3),
});

// ─── New-entity triggers (project / issue type / priority) ───────────────────
//
// These resources carry no "created" timestamp, but their numeric ids increase
// monotonically, so we watermark on the max id seen: the first poll baselines
// (emits nothing) and later polls emit only ids greater than the cursor.
// dedupeKey returns the id as a backstop.

const projectSchema = z.object({ id: z.string(), key: z.string(), name: z.string() });
const namedSchema = z.object({ id: z.string(), name: z.string() });

/** Watermark a list of {id} entities on the max numeric id. */
export function pollNewById<T extends { id: string }>(
  items: T[],
  cursor: string | null,
): PollResult<T> {
  const num = (e: T) => Number(e.id) || 0;
  const maxId = items.reduce((m, e) => Math.max(m, num(e)), 0);
  if (cursor === null) return { items: [], nextCursor: String(maxId) };
  const cur = Number(cursor) || 0;
  const fresh = items.filter((e) => num(e) > cur).sort((a, b) => num(a) - num(b));
  return { items: fresh, nextCursor: String(Math.max(cur, maxId)) };
}

async function fetchProjects(ctx: {
  connection: unknown;
  fetch: PollContext['fetch'];
}): Promise<z.infer<typeof projectSchema>[]> {
  const { cloudId } = await fetchSite(ctx);
  const res = await jiraApi(ctx, cloudId, '/rest/api/3/project/search', {
    query: { maxResults: '50', orderBy: '-key' },
  });
  const body = await res.json<{ values?: { id?: string; key?: string; name?: string }[] }>();
  return (body.values ?? []).map((p) => ({ id: p.id ?? '', key: p.key ?? '', name: p.name ?? '' }));
}

async function fetchIssueTypes(ctx: {
  connection: unknown;
  fetch: PollContext['fetch'];
}): Promise<z.infer<typeof namedSchema>[]> {
  const { cloudId } = await fetchSite(ctx);
  const res = await jiraApi(ctx, cloudId, '/rest/api/3/issuetype');
  const body = await res.json<{ id?: string; name?: string }[]>();
  return (body ?? []).map((t) => ({ id: t.id ?? '', name: t.name ?? '' }));
}

async function fetchPriorities(ctx: {
  connection: unknown;
  fetch: PollContext['fetch'];
}): Promise<z.infer<typeof namedSchema>[]> {
  const { cloudId } = await fetchSite(ctx);
  const res = await jiraApi(ctx, cloudId, '/rest/api/3/priority/search', {
    query: { maxResults: '100' },
  });
  const body = await res.json<{ values?: { id?: string; name?: string }[] }>();
  return (body.values ?? []).map((p) => ({ id: p.id ?? '', name: p.name ?? '' }));
}

export const newProject = defineTrigger<typeof projectSchema>({
  key: 'new_project',
  displayName: 'New Project',
  description: 'Fires when a new project is created.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: projectSchema,
  dedupeKey: (p) => p.id,
  poll: async (ctx) => pollNewById(await fetchProjects(ctx), ctx.cursor),
  fetchSamples: async (ctx) => (await fetchProjects(ctx)).slice(0, 3),
});

export const newIssueType = defineTrigger<typeof namedSchema>({
  key: 'new_issue_type',
  displayName: 'New Issue Type',
  description: 'Fires when a new issue type is added.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: namedSchema,
  dedupeKey: (t) => t.id,
  poll: async (ctx) => pollNewById(await fetchIssueTypes(ctx), ctx.cursor),
  fetchSamples: async (ctx) => (await fetchIssueTypes(ctx)).slice(0, 3),
});

export const newPriority = defineTrigger<typeof namedSchema>({
  key: 'new_priority',
  displayName: 'New Priority',
  description: 'Fires when a new priority is added.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: namedSchema,
  dedupeKey: (p) => p.id,
  poll: async (ctx) => pollNewById(await fetchPriorities(ctx), ctx.cursor),
  fetchSamples: async (ctx) => (await fetchPriorities(ctx)).slice(0, 3),
});

export const jiraTriggers = [
  newIssue,
  updatedIssue,
  statusChanged,
  newComment,
  newProject,
  newIssueType,
  newPriority,
] as const;
