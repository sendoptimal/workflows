/**
 * Shared GitHub REST helpers.
 *
 * All requests use the OAuth user token as a Bearer credential and the pinned
 * API version. Docs:
 *   - Auth header / version: https://docs.github.com/en/rest/about-the-rest-api/api-versions
 *   - REST root: https://api.github.com
 */
import { getAccessToken } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem } from '@ncb/sdk';

export const GITHUB_API = 'https://api.github.com';
/** Pinned API version — requests without this header default to it anyway. */
export const GITHUB_API_VERSION = '2022-11-28';

/** Standard headers for a GitHub REST call (read or write). */
export function ghHeaders(connection: unknown): Record<string, string> {
  return {
    Authorization: `Bearer ${getAccessToken(connection)}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'Content-Type': 'application/json',
  };
}

/** Split an `owner/repo` full name into its parts, validating the shape. */
export function splitRepo(full: string): { owner: string; repo: string } {
  const slash = full.indexOf('/');
  const owner = slash === -1 ? '' : full.slice(0, slash);
  const repo = slash === -1 ? '' : full.slice(slash + 1);
  if (!owner || !repo) {
    throw new Error(`Invalid repository "${full}". Expected "owner/repo".`);
  }
  return { owner, repo };
}

/** Encode an `owner/repo` into a path segment pair. */
export function repoPath(full: string): string {
  const { owner, repo } = splitRepo(full);
  return `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

/** UTF-8 → base64 (GitHub's Contents API takes base64-encoded file bodies). */
export function toBase64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

/**
 * Read the sibling `repo` field a dependent dropdown is scoped to. Repo-scoped
 * pickers (branches, labels, …) can only load once the user has chosen a repo,
 * so we return null (→ empty list) until then.
 */
function depRepo(ctx: LoadOptionsContext): string | null {
  const repo = ctx.dependsOn?.repo;
  return typeof repo === 'string' && repo.includes('/') ? repo : null;
}

/**
 * GET a repo sub-resource for a loadOptions picker, returning [] on any error
 * (missing repo, non-2xx) so the form degrades to free text instead of breaking.
 */
async function loadRepoScoped<T>(
  ctx: LoadOptionsContext,
  path: string,
  map: (item: T) => OptionItem | null,
): Promise<OptionItem[]> {
  const repo = depRepo(ctx);
  if (!repo) return [];
  const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(repo)}/${path}`, {
    headers: ghHeaders(ctx.connection),
  });
  if (res.status < 200 || res.status >= 300) return [];
  const items = await res.json<T[]>();
  return (items ?? []).map(map).filter((o): o is OptionItem => o !== null);
}

/**
 * loadOptions for a repository picker: the user's 100 most-recently-updated
 * repos they can administer. Docs: https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user
 */
export async function loadRepoOptions(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const params = new URLSearchParams({
    per_page: '100',
    sort: 'updated',
    affiliation: 'owner,collaborator,organization_member',
  });
  const res = await ctx.fetch(`${GITHUB_API}/user/repos?${params.toString()}`, {
    headers: ghHeaders(ctx.connection),
  });
  if (res.status < 200 || res.status >= 300) return [];
  const repos = await res.json<{ full_name?: string; archived?: boolean }[]>();
  return (repos ?? [])
    .filter(
      (r): r is { full_name: string; archived?: boolean } => Boolean(r.full_name) && !r.archived,
    )
    .map((r) => ({ label: r.full_name, value: r.full_name }));
}

/** Organization picker: the orgs the authenticated user belongs to. */
export async function loadOrgOptions(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const res = await ctx.fetch(`${GITHUB_API}/user/orgs?per_page=100`, {
    headers: ghHeaders(ctx.connection),
  });
  if (res.status < 200 || res.status >= 300) return [];
  const orgs = await res.json<{ login?: string }[]>();
  return (orgs ?? [])
    .filter((o): o is { login: string } => Boolean(o.login))
    .map((o) => ({ label: o.login, value: o.login }));
}

/** Branch picker for the repo chosen in the sibling `repo` field. */
export async function loadBranchOptions(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  return loadRepoScoped<{ name?: string }>(ctx, 'branches?per_page=100', (b) =>
    b.name ? { label: b.name, value: b.name } : null,
  );
}

/** Label picker for the repo chosen in the sibling `repo` field. */
export async function loadLabelOptions(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  return loadRepoScoped<{ name?: string }>(ctx, 'labels?per_page=100', (l) =>
    l.name ? { label: l.name, value: l.name } : null,
  );
}

/** Collaborator (assignable user) picker for the sibling `repo` field. */
export async function loadCollaboratorOptions(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  return loadRepoScoped<{ login?: string }>(ctx, 'collaborators?per_page=100', (u) =>
    u.login ? { label: `@${u.login}`, value: u.login } : null,
  );
}

/** Open-milestone picker for the sibling `repo` field (value is the number). */
export async function loadMilestoneOptions(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  return loadRepoScoped<{ title?: string; number?: number }>(
    ctx,
    'milestones?state=open&per_page=100',
    (m) => (m.title && typeof m.number === 'number' ? { label: m.title, value: m.number } : null),
  );
}
