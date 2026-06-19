/**
 * GitHub polling triggers — for account-level events that DON'T fit the
 * per-repo webhook model (there is no repo to hang a `/repos/{o}/{r}/hooks`
 * subscription on). These poll the authenticated user's REST feeds on the
 * platform's poller, mirroring Zapier's GitHub triggers (which are polling too).
 *
 * Cursor convention (same as the Jira pack): the cursor is a string watermark.
 *   - First poll (`cursor === null`) establishes the watermark and emits nothing
 *     — otherwise connecting a flow would replay the entire existing backlog.
 *   - Later polls emit only items past the watermark, oldest-first, and advance
 *     it. `dedupeKey` collapses any redelivery at the boundary.
 *
 * Two watermark strategies:
 *   - timestamp (created_at / updated_at) for resources that carry one
 *   - max numeric id for resources that don't (orgs) — ids increase monotonically
 *
 * Endpoints/fields verified against https://docs.github.com/en/rest.
 */
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';
import { GITHUB_API, ghHeaders, loadOrgOptions } from './github.js';

// ─── Cursor helpers ──────────────────────────────────────────────────────────

/** Parse an ISO timestamp to epoch ms; non-parseable → 0. */
function ms(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

/** Watermark a list on a per-item timestamp (created_at / updated_at). */
function pollByTimestamp<T>(
  items: T[],
  stamp: (item: T) => number,
  cursor: string | null,
): PollResult<T> {
  const maxStamp = items.reduce((m, i) => Math.max(m, stamp(i)), 0);
  if (cursor === null) return { items: [], nextCursor: String(maxStamp) };
  const cursorMs = Number(cursor) || 0;
  const fresh = items.filter((i) => stamp(i) > cursorMs).sort((a, b) => stamp(a) - stamp(b));
  return { items: fresh, nextCursor: String(Math.max(cursorMs, maxStamp)) };
}

/** Watermark a list of {id:number} entities on the max id (no timestamp case). */
function pollByMaxId<T extends { id: number }>(items: T[], cursor: string | null): PollResult<T> {
  const maxId = items.reduce((m, e) => Math.max(m, e.id), 0);
  if (cursor === null) return { items: [], nextCursor: String(maxId) };
  const cur = Number(cursor) || 0;
  const fresh = items.filter((e) => e.id > cur).sort((a, b) => a.id - b.id);
  return { items: fresh, nextCursor: String(Math.max(cur, maxId)) };
}

/** GET a JSON array from the GitHub API, returning [] on any non-2xx. */
async function getList<T>(
  ctx: { connection: unknown; fetch: PollContext['fetch'] },
  path: string,
): Promise<T[]> {
  const res = await ctx.fetch(`${GITHUB_API}/${path}`, { headers: ghHeaders(ctx.connection) });
  if (res.status < 200 || res.status >= 300) return [];
  return (await res.json<T[]>()) ?? [];
}

// ─── Schemas (catchall keeps the full GitHub object intact) ──────────────────

const repoSample = z
  .object({ id: z.number(), full_name: z.string(), created_at: z.string() })
  .catchall(z.unknown());
type RepoSample = z.infer<typeof repoSample>;

const notificationSample = z
  .object({ id: z.string(), updated_at: z.string() })
  .catchall(z.unknown());
type NotificationSample = z.infer<typeof notificationSample>;

const gistSample = z.object({ id: z.string(), created_at: z.string() }).catchall(z.unknown());
type GistSample = z.infer<typeof gistSample>;

const orgSample = z.object({ id: z.number(), login: z.string() }).catchall(z.unknown());
type OrgSample = z.infer<typeof orgSample>;

// ─── Fetchers ────────────────────────────────────────────────────────────────

function fetchNewRepos(ctx: {
  connection: unknown;
  fetch: PollContext['fetch'];
  nodeInputs: Record<string, unknown>;
}): Promise<RepoSample[]> {
  const org = typeof ctx.nodeInputs.org === 'string' ? ctx.nodeInputs.org.trim() : '';
  const path = org
    ? `orgs/${encodeURIComponent(org)}/repos?sort=created&direction=desc&per_page=100`
    : `user/repos?sort=created&direction=desc&affiliation=owner&per_page=100`;
  return getList<RepoSample>(ctx, path);
}

// ─── Triggers ────────────────────────────────────────────────────────────────

export const newRepository = defineTrigger<typeof repoSample>({
  key: 'new_repository',
  displayName: 'New Repository',
  description: 'Polls for repositories you create (optionally scoped to an organization).',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: repoSample,
  inputs: z.object({
    org: z.string().optional().meta({
      title: 'Organization',
      description: 'Optional: watch a specific org instead of your personal repositories.',
    }),
  }),
  loadOptions: { org: loadOrgOptions },
  dedupeKey: (r) => String(r.id),
  poll: async (ctx) =>
    pollByTimestamp(await fetchNewRepos(ctx), (r) => ms(r.created_at), ctx.cursor),
  fetchSamples: async (ctx) => (await fetchNewRepos(ctx)).slice(0, 3),
});

export const newNotification = defineTrigger<typeof notificationSample>({
  key: 'new_notification',
  displayName: 'New Notification',
  description: 'Polls for new unread notifications on your GitHub account.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: notificationSample,
  // A thread re-surfaces (new updated_at) on each new activity, so key on both.
  dedupeKey: (n) => `${n.id}:${n.updated_at}`,
  poll: async (ctx) =>
    pollByTimestamp(
      await getList<NotificationSample>(ctx, 'notifications?all=false&per_page=50'),
      (n) => ms(n.updated_at),
      ctx.cursor,
    ),
  fetchSamples: async (ctx) =>
    (await getList<NotificationSample>(ctx, 'notifications?all=true&per_page=3')).slice(0, 3),
});

export const newGist = defineTrigger<typeof gistSample>({
  key: 'new_gist',
  displayName: 'New Gist',
  description: 'Polls for gists you create.',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: gistSample,
  dedupeKey: (g) => g.id,
  poll: async (ctx) =>
    pollByTimestamp(
      await getList<GistSample>(ctx, 'gists?per_page=100'),
      (g) => ms(g.created_at),
      ctx.cursor,
    ),
  fetchSamples: async (ctx) => (await getList<GistSample>(ctx, 'gists?per_page=3')).slice(0, 3),
});

export const newOrganization = defineTrigger<typeof orgSample>({
  key: 'new_organization',
  displayName: 'New Organization',
  description: 'Polls for organizations you join or create (no timestamp — watermarks on org id).',
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: orgSample,
  dedupeKey: (o) => String(o.id),
  poll: async (ctx) =>
    pollByMaxId(await getList<OrgSample>(ctx, 'user/orgs?per_page=100'), ctx.cursor),
  fetchSamples: async (ctx) => (await getList<OrgSample>(ctx, 'user/orgs?per_page=3')).slice(0, 3),
});

export const githubPollingTriggers = [
  newRepository,
  newNotification,
  newGist,
  newOrganization,
] as const;
