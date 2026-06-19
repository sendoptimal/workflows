/**
 * Shared Jira Cloud REST helpers: cloudId resolution, authenticated fetch, and
 * the loadOptions dropdowns (projects, issue types, assignees, priorities,
 * statuses/transitions, link types, boards, sprints).
 *
 * All REST calls go through https://api.atlassian.com/ex/jira/<cloudId>/… — the
 * 3LO access token is account-scoped, not site-scoped, so we must resolve the
 * cloudId from the accessible-resources endpoint first.
 */
import { assertOk, extractApiErrorMessage, getAccessToken } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem, SafeFetch, SafeFetchResponse } from '@ncb/sdk';

const ACCESSIBLE_RESOURCES = 'https://api.atlassian.com/oauth/token/accessible-resources';
const EX_BASE = 'https://api.atlassian.com/ex/jira';

interface BaseCtx {
  connection: unknown;
  fetch: SafeFetch;
}

interface AccessibleResource {
  id: string;
  name?: string;
  url?: string;
}

/**
 * Fetch the first accessible Jira site (cloudId + browsable base URL). Exposed
 * for loadOptions and polling triggers, neither of which has a kv to cache in.
 */
export async function fetchSite(ctx: BaseCtx): Promise<{ cloudId: string; siteUrl: string }> {
  const res = await ctx.fetch(ACCESSIBLE_RESOURCES, {
    headers: {
      Authorization: `Bearer ${getAccessToken(ctx.connection)}`,
      Accept: 'application/json',
    },
  });
  await assertOk(res, { provider: 'Jira', action: 'list accessible sites' });
  const sites = (await res.json<AccessibleResource[]>()) ?? [];
  const site = sites[0];
  if (!site?.id) {
    throw new Error(
      'No Jira site is accessible with this connection. Re-authorize and grant access to a site.',
    );
  }
  return { cloudId: site.id, siteUrl: site.url ?? '' };
}

/** Convenience: just the cloudId. */
export async function fetchCloudId(ctx: BaseCtx): Promise<string> {
  return (await fetchSite(ctx)).cloudId;
}

/**
 * Resolve cloudId. NOT cached: kv is flow-scoped (org:<id>:flow:<id>), so two
 * Jira nodes using different connections in one flow would collide on a single
 * cached cloudId and hit the wrong site. The extra accessible-resources call per
 * run is cheap and always correct.
 */
export async function resolveCloudId(ctx: BaseCtx): Promise<string> {
  return fetchCloudId(ctx);
}

/**
 * Throw a clean error for a failed Jira call, parsing Jira's error shape
 * (`{ errorMessages: [...], errors: { field: msg } }`) which the generic
 * extractor doesn't recognise. Falls back to the generic extractor otherwise.
 */
async function assertJiraOk(res: SafeFetchResponse, action: string): Promise<void> {
  if (res.status >= 200 && res.status < 300) return;
  let text = '';
  try {
    text = await res.text();
  } catch {
    /* body unreadable — status is still informative */
  }
  let detail = '';
  try {
    const body = JSON.parse(text) as { errorMessages?: unknown; errors?: unknown };
    const parts: string[] = [];
    if (Array.isArray(body.errorMessages)) {
      parts.push(...body.errorMessages.filter((m): m is string => typeof m === 'string'));
    }
    if (body.errors && typeof body.errors === 'object') {
      for (const [field, msg] of Object.entries(body.errors as Record<string, unknown>)) {
        parts.push(`${field}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
      }
    }
    detail = parts.join('; ');
  } catch {
    /* not JSON — fall through */
  }
  if (!detail) detail = extractApiErrorMessage(text);
  throw new Error(
    `Jira ${action} failed (HTTP ${String(res.status)})${detail ? `: ${detail}` : ''}`,
  );
}

interface JiraReqInit {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string>;
}

/** Authenticated Jira REST call against a resolved cloudId. */
export async function jiraApi(
  ctx: BaseCtx,
  cloudId: string,
  path: string,
  init: JiraReqInit = {},
): Promise<{ status: number; json: <T>() => Promise<T> }> {
  const qs = init.query ? `?${new URLSearchParams(init.query).toString()}` : '';
  const res = await ctx.fetch(`${EX_BASE}/${cloudId}${path}${qs}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${getAccessToken(ctx.connection)}`,
      Accept: 'application/json',
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  await assertJiraOk(res, path);
  return res;
}

/**
 * Authenticated NON-JSON upload (e.g. multipart attachments). `jiraApi` always
 * sends JSON; attachments need a raw body + the `X-Atlassian-Token: no-check`
 * header Jira requires for file uploads.
 */
export async function jiraUpload(
  ctx: BaseCtx,
  cloudId: string,
  path: string,
  body: Uint8Array,
  contentType: string,
): Promise<{ status: number; json: <T>() => Promise<T> }> {
  const res = await ctx.fetch(`${EX_BASE}/${cloudId}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getAccessToken(ctx.connection)}`,
      Accept: 'application/json',
      'X-Atlassian-Token': 'no-check',
      'Content-Type': contentType,
    },
    body,
  });
  await assertJiraOk(res, path);
  return res;
}

// ─── loadOptions ──────────────────────────────────────────────────────────────
// loadOptions has { connection, fetch, dependsOn } but no kv, so resolve cloudId
// inline. The extra accessible-resources call per dropdown is acceptable.

async function loCloud(ctx: LoadOptionsContext): Promise<string> {
  return fetchCloudId(ctx);
}

function dep(ctx: LoadOptionsContext, key: string): string | undefined {
  const v = ctx.dependsOn[key];
  if (typeof v === 'string') return v === '' ? undefined : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return undefined;
}

/** Projects (paginated via /project/search). */
export async function loadProjects(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const cloudId = await loCloud(ctx);
  const out: OptionItem[] = [];
  let startAt = 0;
  for (let page = 0; page < 20; page++) {
    const res = await jiraApi(ctx, cloudId, '/rest/api/3/project/search', {
      query: { startAt: String(startAt), maxResults: '50' },
    });
    const body = await res.json<{
      values?: { key: string; name: string }[];
      isLast?: boolean;
      total?: number;
    }>();
    for (const p of body.values ?? []) out.push({ label: `${p.name} (${p.key})`, value: p.key });
    if (body.isLast || !body.values || body.values.length === 0) break;
    startAt += body.values.length;
  }
  return out;
}

/** Issue types for the selected project (createmeta). */
export async function loadIssueTypes(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const project = dep(ctx, 'project');
  if (!project) return [];
  const cloudId = await loCloud(ctx);
  const res = await jiraApi(
    ctx,
    cloudId,
    `/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes`,
  );
  const body = await res.json<{
    issueTypes?: { id: string; name: string }[];
    values?: { id: string; name: string }[];
  }>();
  const types = body.issueTypes ?? body.values ?? [];
  return types.map((t) => ({ label: t.name, value: t.id }));
}

/** Assignable users for the selected project. */
export async function loadAssignees(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const project = dep(ctx, 'project');
  const cloudId = await loCloud(ctx);
  const query: Record<string, string> = { maxResults: '100' };
  if (project) query.project = project;
  const res = await jiraApi(ctx, cloudId, '/rest/api/3/user/assignable/search', { query });
  const body =
    await res.json<{ accountId: string; displayName?: string; emailAddress?: string }[]>();
  return (body ?? []).map((u) => ({
    label: u.emailAddress
      ? `${u.displayName ?? u.accountId} (${u.emailAddress})`
      : (u.displayName ?? u.accountId),
    value: u.accountId,
  }));
}

/**
 * Human users for pickers like watchers.
 *
 * Prefer `/user/assignable/search` (scoped to the sibling `issueKey`) because it
 * needs NO special permission — unlike `/users/search` ("get all users"), which
 * requires the admin "Browse users and groups" global permission and 403s for a
 * normal connected account. Any failure degrades to an empty list so the field
 * falls back to free-text / an expression instead of breaking the form.
 */
export async function loadUsers(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  try {
    const cloudId = await loCloud(ctx);
    const issueKey = dep(ctx, 'issueKey');
    const query: Record<string, string> = { maxResults: '100' };
    // Issue-scoped assignable search is permission-safe; the "all users" listing
    // is only reachable by admins, so we only use it when there's no issue.
    const path = issueKey ? '/rest/api/3/user/assignable/search' : '/rest/api/3/users/search';
    if (issueKey) query.issueKey = issueKey;
    const res = await jiraApi(ctx, cloudId, path, { query });
    const body = await res.json<
      {
        accountId?: string;
        displayName?: string;
        emailAddress?: string;
        accountType?: string;
        active?: boolean;
      }[]
    >();
    return (body ?? [])
      .filter((u) => Boolean(u.accountId) && u.accountType !== 'app' && u.active !== false)
      .map((u) => ({
        label: u.emailAddress
          ? `${u.displayName ?? u.accountId} (${u.emailAddress})`
          : (u.displayName ?? u.accountId ?? ''),
        value: u.accountId ?? '',
      }));
  } catch {
    return [];
  }
}

/** Priorities. */
export async function loadPriorities(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const cloudId = await loCloud(ctx);
  const res = await jiraApi(ctx, cloudId, '/rest/api/3/priority');
  const body = await res.json<{ id: string; name: string }[]>();
  return (body ?? []).map((p) => ({ label: p.name, value: p.id }));
}

/** Issue link types. */
export async function loadLinkTypes(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const cloudId = await loCloud(ctx);
  const res = await jiraApi(ctx, cloudId, '/rest/api/3/issueLinkType');
  const body = await res.json<{
    issueLinkTypes?: { id: string; name: string; inward: string; outward: string }[];
  }>();
  return (body.issueLinkTypes ?? []).map((t) => ({
    label: `${t.name} (${t.outward})`,
    value: t.name,
  }));
}

/** Available transitions for a specific issue (dependsOn issueKey). */
export async function loadTransitions(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const issueKey = dep(ctx, 'issueKey');
  if (!issueKey) return [];
  const cloudId = await loCloud(ctx);
  const res = await jiraApi(
    ctx,
    cloudId,
    `/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`,
  );
  const body = await res.json<{
    transitions?: { id: string; name: string; to?: { name?: string } }[];
  }>();
  return (body.transitions ?? []).map((t) => ({
    label: t.to?.name ? `${t.name} → ${t.to.name}` : t.name,
    value: t.id,
  }));
}

/** Boards (Agile API). */
export async function loadBoards(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const cloudId = await loCloud(ctx);
  const out: OptionItem[] = [];
  let startAt = 0;
  for (let page = 0; page < 20; page++) {
    const res = await jiraApi(ctx, cloudId, '/rest/agile/1.0/board', {
      query: { startAt: String(startAt), maxResults: '50' },
    });
    const body = await res.json<{ values?: { id: number; name: string }[]; isLast?: boolean }>();
    for (const b of body.values ?? []) out.push({ label: b.name, value: b.id });
    if (body.isLast || !body.values || body.values.length === 0) break;
    startAt += body.values.length;
  }
  return out;
}

/** Sprints for the selected board (Agile API; paginates with isLast, no total). */
export async function loadSprints(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const board = dep(ctx, 'board');
  if (!board) return [];
  const cloudId = await loCloud(ctx);
  const out: OptionItem[] = [];
  let startAt = 0;
  for (let page = 0; page < 20; page++) {
    const res = await jiraApi(
      ctx,
      cloudId,
      `/rest/agile/1.0/board/${encodeURIComponent(board)}/sprint`,
      {
        query: { startAt: String(startAt), maxResults: '50' },
      },
    );
    const body = await res.json<{
      values?: { id: number; name: string; state: string }[];
      isLast?: boolean;
    }>();
    for (const s of body.values ?? []) out.push({ label: `${s.name} [${s.state}]`, value: s.id });
    if (body.isLast || !body.values || body.values.length === 0) break;
    startAt += body.values.length;
  }
  return out;
}
