/**
 * GitHub actions & searches. Each calls the GitHub REST API with the
 * connection's OAuth user token (Bearer) and JSON request bodies. Every call
 * routes its response through `assertOk` so a non-2xx surfaces GitHub's real
 * `message` — except "Find" units, which treat 404 as "not found" rather than
 * an error so they compose into find-or-create flows.
 *
 * All endpoints/field names below are verified against the live REST docs:
 *   https://docs.github.com/en/rest
 */
import { z } from 'zod';
import { assertOk, defineUnit } from '@ncb/sdk';
import type { SafeFetch } from '@ncb/sdk';
import {
  GITHUB_API,
  ghHeaders,
  loadBranchOptions,
  loadCollaboratorOptions,
  loadLabelOptions,
  loadMilestoneOptions,
  loadRepoOptions,
  repoPath,
  splitRepo,
  toBase64,
} from './github.js';

/** Split a comma/newline-separated list into trimmed non-empty values. */
function splitList(v: string | undefined): string[] {
  if (!v) return [];
  return v
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Encode each `path` segment but keep the slashes (GitHub Contents API path). */
function encodePath(path: string): string {
  return path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

const SHA_RE = /^[0-9a-f]{40}$/i;

const repoField = z.string().meta({
  title: 'Repository',
  description: 'Target repository as owner/repo (e.g. octocat/hello-world).',
});

const issueNumberField = z.number().int().positive().meta({
  title: 'Issue or PR Number',
  description: 'The issue or pull request number.',
});

// ─── Issues ───────────────────────────────────────────────────────────────────

export const createIssue = defineUnit({
  key: 'create_issue',
  displayName: 'Create Issue',
  description: 'Open a new issue in a repository.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: {
    repo: loadRepoOptions,
    labels: loadLabelOptions,
    assignees: loadCollaboratorOptions,
    milestone: loadMilestoneOptions,
  },
  inputs: z.object({
    repo: repoField,
    title: z.string().min(1).meta({ title: 'Title', description: 'The issue title.' }),
    body: z.string().optional().meta({
      title: 'Body',
      description: 'The issue description (Markdown supported).',
    }),
    labels: z.string().optional().meta({
      title: 'Labels',
      description: 'Comma-separated label names to apply (e.g. bug, help wanted).',
    }),
    assignees: z.string().optional().meta({
      title: 'Assignees',
      description: 'Comma-separated GitHub usernames to assign.',
    }),
    milestone: z.coerce.number().int().positive().optional().meta({
      title: 'Milestone',
      description: 'The milestone number to associate with the issue.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = { title: ctx.inputs.title };
    if (ctx.inputs.body) payload.body = ctx.inputs.body;
    const labels = splitList(ctx.inputs.labels);
    if (labels.length) payload.labels = labels;
    const assignees = splitList(ctx.inputs.assignees);
    if (assignees.length) payload.assignees = assignees;
    if (ctx.inputs.milestone) payload.milestone = ctx.inputs.milestone;

    const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/issues`, {
      method: 'POST',
      headers: ghHeaders(ctx.connection),
      body: JSON.stringify(payload),
    });
    await assertOk(res, { provider: 'GitHub', action: 'create issue' });
    return await res.json();
  },
});

export const updateIssue = defineUnit({
  key: 'update_issue',
  displayName: 'Update Issue',
  description: 'Update an existing issue — title, body, state, labels, assignees, or milestone.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: {
    repo: loadRepoOptions,
    labels: loadLabelOptions,
    assignees: loadCollaboratorOptions,
    milestone: loadMilestoneOptions,
  },
  inputs: z.object({
    repo: repoField,
    issue_number: issueNumberField,
    title: z.string().optional().meta({ title: 'Title', description: 'New issue title.' }),
    body: z.string().optional().meta({ title: 'Body', description: 'New issue body (Markdown).' }),
    state: z.enum(['open', 'closed']).optional().meta({
      title: 'State',
      description: 'Set the issue open or closed.',
    }),
    state_reason: z.enum(['completed', 'not_planned', 'duplicate', 'reopened']).optional().meta({
      title: 'State Reason',
      description: 'Reason for the state change (when closing/reopening).',
    }),
    labels: z.string().optional().meta({
      title: 'Labels',
      description: 'Comma-separated labels — REPLACES all existing labels.',
    }),
    assignees: z.string().optional().meta({
      title: 'Assignees',
      description: 'Comma-separated usernames — REPLACES all existing assignees.',
    }),
    milestone: z.coerce.number().int().positive().optional().meta({
      title: 'Milestone',
      description: 'Milestone number to set on the issue.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = {};
    if (ctx.inputs.title !== undefined) payload.title = ctx.inputs.title;
    if (ctx.inputs.body !== undefined) payload.body = ctx.inputs.body;
    if (ctx.inputs.state) payload.state = ctx.inputs.state;
    if (ctx.inputs.state_reason) payload.state_reason = ctx.inputs.state_reason;
    if (ctx.inputs.labels !== undefined) payload.labels = splitList(ctx.inputs.labels);
    if (ctx.inputs.assignees !== undefined) payload.assignees = splitList(ctx.inputs.assignees);
    if (ctx.inputs.milestone) payload.milestone = ctx.inputs.milestone;

    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/issues/${String(ctx.inputs.issue_number)}`,
      {
        method: 'PATCH',
        headers: ghHeaders(ctx.connection),
        body: JSON.stringify(payload),
      },
    );
    await assertOk(res, { provider: 'GitHub', action: 'update issue' });
    return await res.json();
  },
});

export const createIssueComment = defineUnit({
  key: 'create_issue_comment',
  displayName: 'Create Issue Comment',
  description: 'Add a comment to an issue or pull request.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions },
  inputs: z.object({
    repo: repoField,
    issue_number: z.number().int().positive().meta({
      title: 'Issue or PR Number',
      description: 'The issue or pull request number (PRs are issues for comments).',
    }),
    body: z.string().min(1).meta({ title: 'Comment', description: 'The comment text (Markdown).' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/issues/${String(ctx.inputs.issue_number)}/comments`,
      {
        method: 'POST',
        headers: ghHeaders(ctx.connection),
        body: JSON.stringify({ body: ctx.inputs.body }),
      },
    );
    await assertOk(res, { provider: 'GitHub', action: 'create comment' });
    return await res.json();
  },
});

export const addLabels = defineUnit({
  key: 'add_labels',
  displayName: 'Add Labels',
  description: 'Add labels to an issue or pull request (keeps existing labels).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, labels: loadLabelOptions },
  inputs: z.object({
    repo: repoField,
    issue_number: issueNumberField,
    labels: z.string().min(1).meta({
      title: 'Labels',
      description: 'Comma-separated label names to add.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const labels = splitList(ctx.inputs.labels);
    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/issues/${String(ctx.inputs.issue_number)}/labels`,
      {
        method: 'POST',
        headers: ghHeaders(ctx.connection),
        body: JSON.stringify({ labels }),
      },
    );
    await assertOk(res, { provider: 'GitHub', action: 'add labels' });
    return await res.json();
  },
});

export const removeLabel = defineUnit({
  key: 'remove_label',
  displayName: 'Remove Label',
  description: 'Remove a single label from an issue or pull request.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, label: loadLabelOptions },
  inputs: z.object({
    repo: repoField,
    issue_number: issueNumberField,
    label: z.string().min(1).meta({
      title: 'Label',
      description: 'The exact name of the label to remove.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/issues/${String(ctx.inputs.issue_number)}/labels/${encodeURIComponent(ctx.inputs.label)}`,
      { method: 'DELETE', headers: ghHeaders(ctx.connection) },
    );
    await assertOk(res, {
      provider: 'GitHub',
      action: 'remove label',
      hint: (status) => (status === 404 ? 'The issue or that label was not found.' : undefined),
    });
    return await res.json();
  },
});

export const addAssignees = defineUnit({
  key: 'add_assignees',
  displayName: 'Add Assignees',
  description: 'Assign users to an issue or pull request (up to 10, keeps existing).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, assignees: loadCollaboratorOptions },
  inputs: z.object({
    repo: repoField,
    issue_number: issueNumberField,
    assignees: z.string().min(1).meta({
      title: 'Assignees',
      description: 'Comma-separated GitHub usernames to assign.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/issues/${String(ctx.inputs.issue_number)}/assignees`,
      {
        method: 'POST',
        headers: ghHeaders(ctx.connection),
        body: JSON.stringify({ assignees: splitList(ctx.inputs.assignees) }),
      },
    );
    await assertOk(res, { provider: 'GitHub', action: 'add assignees' });
    return await res.json();
  },
});

export const removeAssignees = defineUnit({
  key: 'remove_assignees',
  displayName: 'Remove Assignees',
  description: 'Remove assigned users from an issue or pull request.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, assignees: loadCollaboratorOptions },
  inputs: z.object({
    repo: repoField,
    issue_number: issueNumberField,
    assignees: z.string().min(1).meta({
      title: 'Assignees',
      description: 'Comma-separated GitHub usernames to unassign.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/issues/${String(ctx.inputs.issue_number)}/assignees`,
      {
        method: 'DELETE',
        headers: ghHeaders(ctx.connection),
        body: JSON.stringify({ assignees: splitList(ctx.inputs.assignees) }),
      },
    );
    await assertOk(res, { provider: 'GitHub', action: 'remove assignees' });
    return await res.json();
  },
});

// ─── Pull requests ─────────────────────────────────────────────────────────

export const createPullRequest = defineUnit({
  key: 'create_pull_request',
  displayName: 'Create Pull Request',
  description: 'Open a pull request from one branch into another.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, head: loadBranchOptions, base: loadBranchOptions },
  inputs: z.object({
    repo: repoField,
    title: z.string().min(1).meta({ title: 'Title', description: 'The pull request title.' }),
    head: z.string().min(1).meta({
      title: 'Head Branch',
      description: 'The branch with your changes (use owner:branch for a fork).',
    }),
    base: z.string().min(1).meta({
      title: 'Base Branch',
      description: 'The branch you want changes merged into (e.g. main).',
    }),
    body: z.string().optional().meta({
      title: 'Body',
      description: 'The pull request description (Markdown).',
    }),
    draft: z.boolean().default(false).meta({
      title: 'Draft',
      description: 'Open as a draft pull request.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = {
      title: ctx.inputs.title,
      head: ctx.inputs.head,
      base: ctx.inputs.base,
      draft: ctx.inputs.draft,
    };
    if (ctx.inputs.body) payload.body = ctx.inputs.body;
    const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/pulls`, {
      method: 'POST',
      headers: ghHeaders(ctx.connection),
      body: JSON.stringify(payload),
    });
    await assertOk(res, { provider: 'GitHub', action: 'create pull request' });
    return await res.json();
  },
});

export const updatePullRequest = defineUnit({
  key: 'update_pull_request',
  displayName: 'Update Pull Request',
  description: 'Update a pull request — title, body, state, or base branch.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, base: loadBranchOptions },
  inputs: z.object({
    repo: repoField,
    pull_number: z.number().int().positive().meta({
      title: 'Pull Request Number',
      description: 'The pull request number.',
    }),
    title: z.string().optional().meta({ title: 'Title', description: 'New PR title.' }),
    body: z
      .string()
      .optional()
      .meta({ title: 'Body', description: 'New PR description (Markdown).' }),
    state: z.enum(['open', 'closed']).optional().meta({
      title: 'State',
      description: 'Set the pull request open or closed.',
    }),
    base: z.string().optional().meta({
      title: 'Base Branch',
      description: 'Change the branch the PR merges into.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = {};
    if (ctx.inputs.title !== undefined) payload.title = ctx.inputs.title;
    if (ctx.inputs.body !== undefined) payload.body = ctx.inputs.body;
    if (ctx.inputs.state) payload.state = ctx.inputs.state;
    if (ctx.inputs.base) payload.base = ctx.inputs.base;
    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/pulls/${String(ctx.inputs.pull_number)}`,
      {
        method: 'PATCH',
        headers: ghHeaders(ctx.connection),
        body: JSON.stringify(payload),
      },
    );
    await assertOk(res, { provider: 'GitHub', action: 'update pull request' });
    return await res.json();
  },
});

export const mergePullRequest = defineUnit({
  key: 'merge_pull_request',
  displayName: 'Merge Pull Request',
  description: 'Merge a pull request into its base branch.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions },
  inputs: z.object({
    repo: repoField,
    pull_number: z.number().int().positive().meta({
      title: 'Pull Request Number',
      description: 'The pull request number to merge.',
    }),
    merge_method: z.enum(['merge', 'squash', 'rebase']).default('merge').meta({
      title: 'Merge Method',
      description: 'How to merge: a merge commit, squash, or rebase.',
    }),
    commit_title: z.string().optional().meta({
      title: 'Commit Title',
      description: 'Title for the merge commit (optional).',
    }),
    commit_message: z.string().optional().meta({
      title: 'Commit Message',
      description: 'Extra detail for the merge commit (optional).',
    }),
    sha: z.string().optional().meta({
      title: 'Head SHA',
      description: 'If set, the merge only proceeds when the PR head still matches this SHA.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = { merge_method: ctx.inputs.merge_method };
    if (ctx.inputs.commit_title) payload.commit_title = ctx.inputs.commit_title;
    if (ctx.inputs.commit_message) payload.commit_message = ctx.inputs.commit_message;
    if (ctx.inputs.sha) payload.sha = ctx.inputs.sha;
    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/pulls/${String(ctx.inputs.pull_number)}/merge`,
      {
        method: 'PUT',
        headers: ghHeaders(ctx.connection),
        body: JSON.stringify(payload),
      },
    );
    await assertOk(res, {
      provider: 'GitHub',
      action: 'merge pull request',
      hint: (status) =>
        status === 405
          ? 'The pull request is not mergeable (conflicts, failing required checks, or already merged).'
          : status === 409
            ? 'The head SHA no longer matches — the branch advanced since you read it.'
            : undefined,
    });
    return await res.json();
  },
});

export const requestReviewers = defineUnit({
  key: 'request_reviewers',
  displayName: 'Request Reviewers',
  description: 'Request reviews on a pull request from users and/or teams.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, reviewers: loadCollaboratorOptions },
  inputs: z.object({
    repo: repoField,
    pull_number: z.number().int().positive().meta({
      title: 'Pull Request Number',
      description: 'The pull request number.',
    }),
    reviewers: z.string().optional().meta({
      title: 'Reviewers',
      description: 'Comma-separated GitHub usernames to request review from.',
    }),
    team_reviewers: z.string().optional().meta({
      title: 'Team Reviewers',
      description: 'Comma-separated team slugs to request review from.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const reviewers = splitList(ctx.inputs.reviewers);
    const teamReviewers = splitList(ctx.inputs.team_reviewers);
    if (!reviewers.length && !teamReviewers.length) {
      throw new Error('Provide at least one reviewer or team reviewer.');
    }
    const payload: Record<string, unknown> = {};
    if (reviewers.length) payload.reviewers = reviewers;
    if (teamReviewers.length) payload.team_reviewers = teamReviewers;
    const res = await ctx.fetch(
      `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/pulls/${String(ctx.inputs.pull_number)}/requested_reviewers`,
      {
        method: 'POST',
        headers: ghHeaders(ctx.connection),
        body: JSON.stringify(payload),
      },
    );
    await assertOk(res, { provider: 'GitHub', action: 'request reviewers' });
    return await res.json();
  },
});

// ─── Files & branches ──────────────────────────────────────────────────────

export const createOrUpdateFile = defineUnit({
  key: 'create_or_update_file',
  displayName: 'Create or Update File',
  description: 'Commit a file to a repository, creating it or updating it in place.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, branch: loadBranchOptions },
  inputs: z.object({
    repo: repoField,
    path: z.string().min(1).meta({
      title: 'File Path',
      description: 'Path to the file in the repo (e.g. docs/README.md).',
    }),
    content: z.string().meta({
      title: 'Content',
      description: 'The full file contents (plain text — encoded for you).',
    }),
    message: z.string().min(1).meta({
      title: 'Commit Message',
      description: 'The commit message for this change.',
    }),
    branch: z.string().optional().meta({
      title: 'Branch',
      description: 'Branch to commit to (defaults to the repository default branch).',
    }),
    sha: z.string().optional().meta({
      title: 'File SHA',
      description: 'Blob SHA of the file being replaced. Auto-detected if left blank.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const base = `${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/contents/${encodePath(ctx.inputs.path)}`;

    // GitHub requires the current blob SHA to update an existing file. If the
    // caller didn't supply one, look it up; a 404 means the file is new.
    let sha = ctx.inputs.sha;
    if (!sha) {
      const getUrl = ctx.inputs.branch
        ? `${base}?ref=${encodeURIComponent(ctx.inputs.branch)}`
        : base;
      const existing = await ctx.fetch(getUrl, { headers: ghHeaders(ctx.connection) });
      if (existing.status >= 200 && existing.status < 300) {
        const file = await existing.json<{ sha?: string }>();
        if (file && typeof file.sha === 'string') sha = file.sha;
      } else if (existing.status !== 404) {
        await assertOk(existing, { provider: 'GitHub', action: 'read existing file' });
      }
    }

    const payload: Record<string, unknown> = {
      message: ctx.inputs.message,
      content: toBase64(ctx.inputs.content),
    };
    if (ctx.inputs.branch) payload.branch = ctx.inputs.branch;
    if (sha) payload.sha = sha;

    const res = await ctx.fetch(base, {
      method: 'PUT',
      headers: ghHeaders(ctx.connection),
      body: JSON.stringify(payload),
    });
    await assertOk(res, { provider: 'GitHub', action: 'commit file' });
    return await res.json();
  },
});

export const createBranch = defineUnit({
  key: 'create_branch',
  displayName: 'Create Branch',
  description: 'Create a new branch from an existing branch or commit SHA.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions, source: loadBranchOptions },
  inputs: z.object({
    repo: repoField,
    branch: z.string().min(1).meta({
      title: 'New Branch Name',
      description: 'Name for the new branch (without refs/heads/).',
    }),
    source: z.string().optional().meta({
      title: 'Source Branch or SHA',
      description:
        'Branch name or 40-char commit SHA to branch from. Defaults to the repo default branch.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const repo = repoPath(ctx.inputs.repo);
    const headers = ghHeaders(ctx.connection);

    // Resolve the base commit SHA.
    let sha: string | undefined;
    const source = ctx.inputs.source?.trim();
    if (source && SHA_RE.test(source)) {
      sha = source;
    } else {
      let branchName = source;
      if (!branchName) {
        const repoRes = await ctx.fetch(`${GITHUB_API}/repos/${repo}`, { headers });
        await assertOk(repoRes, { provider: 'GitHub', action: 'read repository' });
        const info = await repoRes.json<{ default_branch?: string }>();
        branchName = info.default_branch;
        if (!branchName) throw new Error('GitHub: could not determine the default branch.');
      }
      const refRes = await ctx.fetch(
        `${GITHUB_API}/repos/${repo}/git/ref/heads/${encodeURIComponent(branchName)}`,
        { headers },
      );
      await assertOk(refRes, {
        provider: 'GitHub',
        action: 'resolve source branch',
        hint: (status) =>
          status === 404 ? `Source branch "${branchName}" was not found.` : undefined,
      });
      const ref = await refRes.json<{ object?: { sha?: string } }>();
      sha = ref.object?.sha;
      if (!sha) throw new Error('GitHub: source ref response missing object.sha');
    }

    const res = await ctx.fetch(`${GITHUB_API}/repos/${repo}/git/refs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ref: `refs/heads/${ctx.inputs.branch}`, sha }),
    });
    await assertOk(res, {
      provider: 'GitHub',
      action: 'create branch',
      hint: (status) => (status === 422 ? 'A branch with that name may already exist.' : undefined),
    });
    return await res.json();
  },
});

// ─── Releases & gists ──────────────────────────────────────────────────────

export const createRelease = defineUnit({
  key: 'create_release',
  displayName: 'Create Release',
  description: 'Publish a new release for a tag in a repository.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions },
  inputs: z.object({
    repo: repoField,
    tag_name: z.string().min(1).meta({
      title: 'Tag',
      description: 'The tag for the release (created if it does not exist).',
    }),
    target_commitish: z.string().optional().meta({
      title: 'Target',
      description: 'Branch or commit the tag points at (defaults to the default branch).',
    }),
    name: z.string().optional().meta({ title: 'Release Name', description: 'The release title.' }),
    body: z.string().optional().meta({
      title: 'Description',
      description: 'Release notes (Markdown).',
    }),
    draft: z.boolean().default(false).meta({
      title: 'Draft',
      description: 'Save as an unpublished draft.',
    }),
    prerelease: z.boolean().default(false).meta({
      title: 'Pre-release',
      description: 'Mark as a pre-release.',
    }),
    generate_release_notes: z.boolean().default(false).meta({
      title: 'Auto-generate Notes',
      description: 'Let GitHub generate the name and notes automatically.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = {
      tag_name: ctx.inputs.tag_name,
      draft: ctx.inputs.draft,
      prerelease: ctx.inputs.prerelease,
      generate_release_notes: ctx.inputs.generate_release_notes,
    };
    if (ctx.inputs.target_commitish) payload.target_commitish = ctx.inputs.target_commitish;
    if (ctx.inputs.name) payload.name = ctx.inputs.name;
    if (ctx.inputs.body) payload.body = ctx.inputs.body;
    const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/releases`, {
      method: 'POST',
      headers: ghHeaders(ctx.connection),
      body: JSON.stringify(payload),
    });
    await assertOk(res, { provider: 'GitHub', action: 'create release' });
    return await res.json();
  },
});

export const createGist = defineUnit({
  key: 'create_gist',
  displayName: 'Create Gist',
  description: 'Create a gist with a single file.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    filename: z.string().min(1).meta({
      title: 'Filename',
      description: 'The gist filename (e.g. notes.md).',
    }),
    content: z.string().min(1).meta({
      title: 'Content',
      description: 'The file contents.',
    }),
    description: z.string().optional().meta({
      title: 'Description',
      description: 'An optional description for the gist.',
    }),
    public: z.boolean().default(false).meta({
      title: 'Public',
      description: 'Make the gist publicly visible.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload = {
      description: ctx.inputs.description ?? '',
      public: ctx.inputs.public,
      files: { [ctx.inputs.filename]: { content: ctx.inputs.content } },
    };
    const res = await ctx.fetch(`${GITHUB_API}/gists`, {
      method: 'POST',
      headers: ghHeaders(ctx.connection),
      body: JSON.stringify(payload),
    });
    await assertOk(res, { provider: 'GitHub', action: 'create gist' });
    return await res.json();
  },
});

// ─── Dispatch ────────────────────────────────────────────────────────────────

export const repositoryDispatch = defineUnit({
  key: 'repository_dispatch',
  displayName: 'Trigger Repository Dispatch',
  description: 'Send a repository_dispatch event to trigger GitHub Actions workflows.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: { repo: loadRepoOptions },
  inputs: z.object({
    repo: repoField,
    event_type: z.string().min(1).max(100).meta({
      title: 'Event Type',
      description: 'A custom event name your workflow listens for (max 100 chars).',
    }),
    client_payload: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Client Payload',
      description: 'Optional JSON data passed to the workflow as github.event.client_payload.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = { event_type: ctx.inputs.event_type };
    if (ctx.inputs.client_payload) payload.client_payload = ctx.inputs.client_payload;
    const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/dispatches`, {
      method: 'POST',
      headers: ghHeaders(ctx.connection),
      body: JSON.stringify(payload),
    });
    await assertOk(res, { provider: 'GitHub', action: 'repository dispatch' });
    // 204 No Content on success — nothing to parse.
    return { ok: true };
  },
});

// ─── Searches ("Find" units) ─────────────────────────────────────────────────

/**
 * Run a `/search/issues` query scoped to a repo + type and return the matches.
 * Returns the raw search response so the caller can shape the result.
 */
async function searchIssues(
  fetch: SafeFetch,
  connection: unknown,
  repo: string,
  type: 'issue' | 'pr',
  query: string,
): Promise<{ total_count: number; items: Record<string, unknown>[] }> {
  const { owner, repo: name } = splitRepo(repo);
  const q = `${query} repo:${owner}/${name} type:${type}`.trim();
  const params = new URLSearchParams({ q, per_page: '20' });
  const res = await fetch(`${GITHUB_API}/search/issues?${params.toString()}`, {
    headers: ghHeaders(connection),
  });
  await assertOk(res, {
    provider: 'GitHub',
    action: `search ${type === 'pr' ? 'pull requests' : 'issues'}`,
  });
  const body = await res.json<{ total_count?: number; items?: Record<string, unknown>[] }>();
  return { total_count: body.total_count ?? 0, items: body.items ?? [] };
}

export const findIssue = defineUnit({
  key: 'find_issue',
  displayName: 'Find Issue',
  description: 'Search a repository for an issue matching a query (e.g. text in the title).',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 2, backoffMs: 500 },
  loadOptions: { repo: loadRepoOptions },
  inputs: z.object({
    repo: repoField,
    query: z.string().min(1).meta({
      title: 'Query',
      description: 'Search text and qualifiers (e.g. "login bug in:title is:open").',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { total_count, items } = await searchIssues(
      ctx.fetch,
      ctx.connection,
      ctx.inputs.repo,
      'issue',
      ctx.inputs.query,
    );
    return { found: items.length > 0, total_count, issue: items[0] ?? null, items };
  },
});

export const findPullRequest = defineUnit({
  key: 'find_pull_request',
  displayName: 'Find Pull Request',
  description: 'Search a repository for a pull request matching a query.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 2, backoffMs: 500 },
  loadOptions: { repo: loadRepoOptions },
  inputs: z.object({
    repo: repoField,
    query: z.string().min(1).meta({
      title: 'Query',
      description: 'Search text and qualifiers (e.g. "fix flaky test in:title is:open").',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { total_count, items } = await searchIssues(
      ctx.fetch,
      ctx.connection,
      ctx.inputs.repo,
      'pr',
      ctx.inputs.query,
    );
    return { found: items.length > 0, total_count, pull_request: items[0] ?? null, items };
  },
});

export const findOrCreateIssue = defineUnit({
  key: 'find_or_create_issue',
  displayName: 'Find or Create Issue',
  description: 'Find an open issue by exact title in a repo, creating it if none exists.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  loadOptions: {
    repo: loadRepoOptions,
    labels: loadLabelOptions,
    assignees: loadCollaboratorOptions,
  },
  inputs: z.object({
    repo: repoField,
    title: z.string().min(1).meta({
      title: 'Title',
      description: 'The issue title to search for (exact match) and create if missing.',
    }),
    body: z.string().optional().meta({
      title: 'Body',
      description: 'Body used only when creating a new issue.',
    }),
    labels: z.string().optional().meta({
      title: 'Labels',
      description: 'Comma-separated labels applied only when creating.',
    }),
    assignees: z.string().optional().meta({
      title: 'Assignees',
      description: 'Comma-separated usernames applied only when creating.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const title = ctx.inputs.title.trim();
    const { items } = await searchIssues(
      ctx.fetch,
      ctx.connection,
      ctx.inputs.repo,
      'issue',
      `"${title}" in:title`,
    );
    const match = items.find(
      (i) => typeof i.title === 'string' && i.title.toLowerCase() === title.toLowerCase(),
    );
    if (match) return { found: true, created: false, issue: match };

    const payload: Record<string, unknown> = { title };
    if (ctx.inputs.body) payload.body = ctx.inputs.body;
    const labels = splitList(ctx.inputs.labels);
    if (labels.length) payload.labels = labels;
    const assignees = splitList(ctx.inputs.assignees);
    if (assignees.length) payload.assignees = assignees;
    const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(ctx.inputs.repo)}/issues`, {
      method: 'POST',
      headers: ghHeaders(ctx.connection),
      body: JSON.stringify(payload),
    });
    await assertOk(res, { provider: 'GitHub', action: 'create issue' });
    return { found: false, created: true, issue: await res.json() };
  },
});

export const findRepository = defineUnit({
  key: 'find_repository',
  displayName: 'Find Repository',
  description: 'Look up a repository by owner/name, or search if a free-text query is given.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 2, backoffMs: 500 },
  inputs: z.object({
    query: z.string().min(1).meta({
      title: 'Repository or Query',
      description: 'An exact owner/repo (e.g. octocat/hello-world) or search text.',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const q = ctx.inputs.query.trim();
    // Exact owner/repo lookup when the input is a clean full name.
    if (/^[^\s/]+\/[^\s/]+$/.test(q)) {
      const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(q)}`, {
        headers: ghHeaders(ctx.connection),
      });
      if (res.status >= 200 && res.status < 300) {
        return { found: true, repository: await res.json() };
      }
      if (res.status !== 404) {
        await assertOk(res, { provider: 'GitHub', action: 'get repository' });
      }
      // fall through to search on 404
    }
    const params = new URLSearchParams({ q, per_page: '20' });
    const res = await ctx.fetch(`${GITHUB_API}/search/repositories?${params.toString()}`, {
      headers: ghHeaders(ctx.connection),
    });
    await assertOk(res, { provider: 'GitHub', action: 'search repositories' });
    const body = await res.json<{ total_count?: number; items?: unknown[] }>();
    const items = body.items ?? [];
    return {
      found: items.length > 0,
      total_count: body.total_count ?? 0,
      repository: items[0] ?? null,
      items,
    };
  },
});

export const findUser = defineUnit({
  key: 'find_user',
  displayName: 'Find User',
  description: 'Look up a GitHub user by username.',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  retry: { maxAttempts: 2, backoffMs: 500 },
  inputs: z.object({
    username: z.string().min(1).meta({
      title: 'Username',
      description: 'The GitHub login to look up (e.g. octocat).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const res = await ctx.fetch(
      `${GITHUB_API}/users/${encodeURIComponent(ctx.inputs.username.trim())}`,
      { headers: ghHeaders(ctx.connection) },
    );
    if (res.status === 404) return { found: false, user: null };
    await assertOk(res, { provider: 'GitHub', action: 'find user' });
    return { found: true, user: await res.json() };
  },
});

export const githubUnits = [
  // Issues
  createIssue,
  updateIssue,
  createIssueComment,
  addLabels,
  removeLabel,
  addAssignees,
  removeAssignees,
  // Pull requests
  createPullRequest,
  updatePullRequest,
  mergePullRequest,
  requestReviewers,
  // Files & branches
  createOrUpdateFile,
  createBranch,
  // Releases & gists
  createRelease,
  createGist,
  // Dispatch
  repositoryDispatch,
  // Searches
  findIssue,
  findPullRequest,
  findOrCreateIssue,
  findRepository,
  findUser,
] as const;
