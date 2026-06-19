/**
 * GitHub webhook triggers (isolated scope: one repo hook per flow+event).
 *
 * Each trigger auto-registers a per-repo webhook via the GitHub REST API
 * (`POST /repos/{owner}/{repo}/hooks`) pointing at this trigger's unguessable
 * `/hooks/<publicId>` URL, with a freshly generated signing secret. The
 * platform persists the secret and replays it into `verify()`, which checks the
 * `X-Hub-Signature-256` header (HMAC-SHA256 hex of the raw body) using the
 * SDK's `verifyGithubSignature`.
 *
 * Because each hook subscribes to a single event and has its own URL, no
 * event-type fan-out is needed — but many GitHub events carry a sub-type the
 * user may want to narrow to. Most expose it as an `action` field (issues
 * opened/closed/…); a few use a different key (`create`/`delete` →`ref_type`,
 * `status` → `state`). The generic `subtype` config below adds the matching
 * optional filter field and applies it after verification.
 *
 * Docs:
 *   - Webhooks REST:  https://docs.github.com/en/rest/repos/webhooks
 *   - Validating:     https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
 *   - Events:         https://docs.github.com/en/webhooks/webhook-events-and-payloads
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { assertOk, defineTrigger, verifyGithubSignature } from '@ncb/sdk';
import type {
  TriggerSampleContext,
  WebhookLifecycleContext,
  WebhookRegistration,
  WebhookVerifyContext,
} from '@ncb/sdk';
import { GITHUB_API, ghHeaders, loadRepoOptions, repoPath, splitRepo } from './github.js';

/** GitHub scopes needed to manage repo webhooks (informational). */
const MANAGE_SCOPES = ['repo'] as const;

// ─── Sub-type filters ──────────────────────────────────────────────────────

/**
 * Many events carry a discriminator the user may want to narrow to. We expose
 * it as one optional input field and compare it against a payload key:
 *   - most events → `action` (issues opened/closed/…)
 *   - create/delete → `ref_type` (branch/tag)
 *   - status → `state` (pending/success/failure/error)
 */
interface Subtype {
  /** Input field name the user fills (and the form label is derived from). */
  field: string;
  /** Form-field title. */
  title: string;
  /** Payload key whose value is matched against the chosen value. */
  payloadKey: string;
  /** Human-readable list of valid values for the field description. */
  values: string;
}

const ACTION = (values: string): Subtype => ({
  field: 'action',
  title: 'Action',
  payloadKey: 'action',
  values,
});

// ─── Inputs ──────────────────────────────────────────────────────────────────

/** Every trigger needs a target repository. */
const repoInput = z.object({
  repo: z.string().meta({
    title: 'Repository',
    description: 'The repository to watch, as owner/repo (e.g. octocat/hello-world).',
  }),
});

/** Add the sub-type filter field (action / ref_type / state) to the repo input. */
function withSubtype(s: Subtype) {
  return repoInput.extend({
    [s.field]: z
      .string()
      .optional()
      .meta({
        title: s.title,
        description: `Only fire for this ${s.title.toLowerCase()} (${s.values}). Leave empty for all.`,
      }),
  });
}

// ─── Webhook lifecycle ─────────────────────────────────────────────────────

function makeRegister(event: string) {
  return async (ctx: WebhookLifecycleContext): Promise<WebhookRegistration> => {
    const repo = ctx.nodeInputs.repo;
    if (typeof repo !== 'string' || !repo) {
      throw new Error('Select a repository for this trigger before deploying.');
    }
    const secret = randomBytes(32).toString('hex');
    const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(repo)}/hooks`, {
      method: 'POST',
      headers: ghHeaders(ctx.connection),
      body: JSON.stringify({
        name: 'web',
        active: true,
        events: [event],
        config: {
          url: ctx.callbackUrl,
          content_type: 'json',
          secret,
          insecure_ssl: '0',
        },
      }),
    });
    await assertOk(res, {
      provider: 'GitHub',
      action: 'create webhook',
      hint: (status) =>
        status === 404
          ? 'Repository not found, or your account lacks admin rights on it (needed to create webhooks).'
          : undefined,
    });
    const body = await res.json<{ id?: number; url?: string }>();
    if (typeof body.id !== 'number') throw new Error('GitHub: webhook response missing id');
    const { owner, repo: name } = splitRepo(repo);
    return {
      externalId: String(body.id),
      externalUri: body.url ?? `${GITHUB_API}/repos/${owner}/${name}/hooks/${String(body.id)}`,
      // Caller-set secret — GitHub never returns it, so persist ours for verify().
      signingKey: secret,
    };
  };
}

async function unregister(
  ctx: WebhookLifecycleContext & { externalId: string; externalUri: string | null },
): Promise<void> {
  const repo = ctx.nodeInputs.repo;
  const uri =
    ctx.externalUri ??
    (typeof repo === 'string' && repo
      ? `${GITHUB_API}/repos/${repoPath(repo)}/hooks/${ctx.externalId}`
      : null);
  if (!uri) return; // nothing we can address — let the platform drop the row
  const res = await ctx.fetch(uri, { method: 'DELETE', headers: ghHeaders(ctx.connection) });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`GitHub webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

/**
 * Verify the `X-Hub-Signature-256` header: `sha256=<hex>` HMAC-SHA256 of the
 * raw body keyed by the stored secret. The SDK helper throws on any mismatch;
 * a webhook verify() must return a boolean.
 */
function verify(ctx: WebhookVerifyContext): boolean {
  if (!ctx.signingKey) return false;
  const header = ctx.headers['x-hub-signature-256'];
  if (!header) return false;
  try {
    verifyGithubSignature({ secret: ctx.signingKey, body: ctx.rawBody, header });
    return true;
  } catch {
    return false;
  }
}

/** Build the after-verify filter for a sub-type field (drops non-matching). */
function makeFilter(s: Subtype) {
  return ({
    payload,
    nodeInputs,
  }: {
    payload: unknown;
    nodeInputs: Record<string, unknown>;
  }): boolean => {
    const want = nodeInputs[s.field];
    if (!want || typeof want !== 'string') return true;
    const actual = (payload as Record<string, unknown> | null)?.[s.payloadKey];
    return actual === want;
  };
}

/**
 * Best-effort body-based dedupe. GitHub's true idempotency token is the
 * `X-GitHub-Delivery` header (not visible to dedupeKey, which only sees the
 * body), so we derive a stable key from the sub-type + the primary entity id. A
 * redelivery carries the identical body → identical key → collapses to one run;
 * distinct events differ on their entity id. Returns null when no id is found.
 */
function dedupeKey(payload: unknown): string | null {
  const p = payload as Record<string, unknown> | null;
  if (!p) return null;
  const action = typeof p.action === 'string' ? p.action : '';
  const pick = (...keys: string[]): unknown => {
    for (const k of keys) {
      const obj = p[k];
      if (obj && typeof obj === 'object' && 'id' in obj) return (obj as { id?: unknown }).id;
    }
    return undefined;
  };
  const id =
    pick(
      'comment',
      'review',
      'pull_request',
      'issue',
      'release',
      'milestone',
      'label',
      'forkee',
      'discussion',
      'workflow_run',
      'deployment_status',
      'deployment',
      'check_suite',
      'check_run',
    ) ??
    (p.head_commit as { id?: unknown } | undefined)?.id ?? // push
    p.after ?? // push: resulting commit sha
    (typeof p.ref === 'string' && typeof p.ref_type === 'string'
      ? `${p.ref_type}:${p.ref}` // create/delete: branch/tag ref
      : undefined) ??
    (Array.isArray(p.pages) && p.pages.length
      ? (p.pages[0] as { sha?: unknown }).sha // gollum: first wiki page sha
      : undefined) ??
    (typeof p.sha === 'string' ? p.sha : undefined) ?? // status: commit sha
    (typeof p.id === 'number' || typeof p.id === 'string' ? p.id : undefined); // status id, etc.
  if (typeof id !== 'string' && typeof id !== 'number') return null;
  return `${action}:${String(id)}`;
}

// ─── Sample fetching (real recent data shaped like the webhook payload) ──────

/** A minimal `repository` stub for samples (the real webhook carries far more). */
function repoStub(full: string): Record<string, unknown> {
  const { owner, repo } = splitRepo(full);
  return { full_name: full, name: repo, owner: { login: owner } };
}

function makeSamples(
  build: (item: Record<string, unknown>, repo: string) => Record<string, unknown>,
  listPath: (repo: string) => string,
) {
  return async (ctx: TriggerSampleContext): Promise<unknown[]> => {
    const repo = ctx.nodeInputs.repo;
    if (typeof repo !== 'string' || !repo) return [];
    const res = await ctx.fetch(`${GITHUB_API}/repos/${repoPath(repo)}/${listPath(repo)}`, {
      headers: ghHeaders(ctx.connection),
    });
    if (res.status < 200 || res.status >= 300) return [];
    const items = await res.json<Record<string, unknown>[]>();
    return (items ?? []).slice(0, 3).map((item) => build(item, repo));
  };
}

// ─── Trigger factory ─────────────────────────────────────────────────────────

interface TriggerArgs {
  key: string;
  displayName: string;
  description: string;
  /** GitHub event name (https://docs.github.com/en/webhooks/webhook-events-and-payloads). */
  event: string;
  /** Optional sub-type filter (action / ref_type / state). */
  subtype?: Subtype;
  fetchSamples?: (ctx: TriggerSampleContext) => Promise<unknown[]>;
}

function webhookTrigger(args: TriggerArgs) {
  const inputs = args.subtype ? withSubtype(args.subtype) : repoInput;
  return defineTrigger<z.ZodTypeAny, unknown>({
    key: args.key,
    displayName: args.displayName,
    description: args.description,
    type: 'webhook',
    setupEventLabel: 'Trigger',
    inputs,
    loadOptions: { repo: loadRepoOptions },
    manageScopes: [...MANAGE_SCOPES],
    register: makeRegister(args.event),
    unregister,
    verify,
    ...(args.subtype ? { filter: makeFilter(args.subtype) } : {}),
    dedupeKey,
    ...(args.fetchSamples ? { fetchSamples: args.fetchSamples } : {}),
    // Full payload passes through untouched; the VariablePicker walks every field.
    sampleSchema: z.unknown(),
  });
}

// ─── Triggers ─────────────────────────────────────────────────────────────────

export const pushEvent = webhookTrigger({
  key: 'push',
  displayName: 'Push',
  description: 'Triggers when commits are pushed to the repository.',
  event: 'push',
});

export const createRefEvent = webhookTrigger({
  key: 'create_ref',
  displayName: 'New Branch or Tag',
  description: 'Triggers when a branch or tag is created in the repository.',
  event: 'create',
  // `create` has no `action`; it carries `ref_type` (branch | tag).
  subtype: { field: 'ref_type', title: 'Ref Type', payloadKey: 'ref_type', values: 'branch, tag' },
});

export const deleteRefEvent = webhookTrigger({
  key: 'delete_ref',
  displayName: 'Branch or Tag Deleted',
  description: 'Triggers when a branch or tag is deleted from the repository.',
  event: 'delete',
  subtype: { field: 'ref_type', title: 'Ref Type', payloadKey: 'ref_type', values: 'branch, tag' },
});

export const issueEvent = webhookTrigger({
  key: 'issue_event',
  displayName: 'Issue Activity',
  description: 'Triggers when an issue is opened, edited, closed, reopened, etc.',
  event: 'issues',
  subtype: ACTION(
    'opened, edited, closed, reopened, assigned, unassigned, labeled, unlabeled, milestoned',
  ),
  fetchSamples: makeSamples(
    (issue, repo) => ({ action: 'opened', issue, repository: repoStub(repo), sender: issue.user }),
    () => 'issues?state=all&per_page=3',
  ),
});

export const issueCommentEvent = webhookTrigger({
  key: 'issue_comment',
  displayName: 'Issue Comment',
  description: 'Triggers when a comment is created on an issue or pull request.',
  event: 'issue_comment',
  subtype: ACTION('created, edited, deleted'),
  fetchSamples: makeSamples(
    (comment, repo) => ({
      action: 'created',
      comment,
      repository: repoStub(repo),
      sender: comment.user,
    }),
    () => 'issues/comments?per_page=3&sort=created&direction=desc',
  ),
});

export const commitCommentEvent = webhookTrigger({
  key: 'commit_comment',
  displayName: 'New Commit Comment',
  description: 'Triggers when a comment is created on a commit.',
  event: 'commit_comment',
  fetchSamples: makeSamples(
    (comment, repo) => ({
      action: 'created',
      comment,
      repository: repoStub(repo),
      sender: comment.user,
    }),
    () => 'comments?per_page=3',
  ),
});

export const pullRequestEvent = webhookTrigger({
  key: 'pull_request',
  displayName: 'Pull Request Activity',
  description: 'Triggers when a pull request is opened, edited, closed, merged, etc.',
  event: 'pull_request',
  subtype: ACTION(
    'opened, edited, closed, reopened, synchronize, ready_for_review, review_requested, assigned, labeled',
  ),
  fetchSamples: makeSamples(
    (pr, repo) => ({
      action: 'opened',
      number: pr.number,
      pull_request: pr,
      repository: repoStub(repo),
      sender: pr.user,
    }),
    () => 'pulls?state=all&per_page=3&sort=updated&direction=desc',
  ),
});

export const pullRequestReviewEvent = webhookTrigger({
  key: 'pull_request_review',
  displayName: 'Pull Request Review',
  description: 'Triggers when a review on a pull request is submitted, edited, or dismissed.',
  event: 'pull_request_review',
  subtype: ACTION('submitted, edited, dismissed'),
});

export const pullRequestReviewCommentEvent = webhookTrigger({
  key: 'pull_request_review_comment',
  displayName: 'Pull Request Review Comment',
  description: "Triggers when a comment is added to a pull request's diff (code review).",
  event: 'pull_request_review_comment',
  subtype: ACTION('created, edited, deleted'),
});

export const releaseEvent = webhookTrigger({
  key: 'release',
  displayName: 'Release',
  description: 'Triggers when a release is published, edited, released, or deleted.',
  event: 'release',
  subtype: ACTION('published, unpublished, created, edited, prereleased, released, deleted'),
  fetchSamples: makeSamples(
    (release, repo) => ({
      action: 'published',
      release,
      repository: repoStub(repo),
      sender: release.author,
    }),
    () => 'releases?per_page=3',
  ),
});

export const labelEvent = webhookTrigger({
  key: 'label',
  displayName: 'Label',
  description: 'Triggers when a label is created, edited, or deleted in the repository.',
  event: 'label',
  subtype: ACTION('created, edited, deleted'),
  fetchSamples: makeSamples(
    (label, repo) => ({ action: 'created', label, repository: repoStub(repo) }),
    () => 'labels?per_page=3',
  ),
});

export const milestoneEvent = webhookTrigger({
  key: 'milestone',
  displayName: 'Milestone',
  description: 'Triggers when a milestone is created, closed, opened, edited, or deleted.',
  event: 'milestone',
  subtype: ACTION('created, closed, opened, edited, deleted'),
  fetchSamples: makeSamples(
    (milestone, repo) => ({ action: 'created', milestone, repository: repoStub(repo) }),
    () => 'milestones?state=all&per_page=3',
  ),
});

export const forkEvent = webhookTrigger({
  key: 'fork',
  displayName: 'Fork',
  description: 'Triggers when the repository is forked.',
  event: 'fork',
  fetchSamples: makeSamples(
    (forkee, repo) => ({
      forkee,
      repository: repoStub(repo),
      sender: (forkee as { owner?: unknown }).owner,
    }),
    () => 'forks?per_page=3&sort=newest',
  ),
});

export const starEvent = webhookTrigger({
  key: 'star',
  displayName: 'Star',
  description: 'Triggers when the repository is starred or unstarred.',
  event: 'star',
  subtype: ACTION('created, deleted'),
});

export const memberEvent = webhookTrigger({
  key: 'member',
  displayName: 'Collaborator Change',
  description: 'Triggers when a collaborator is added to, removed from, or changed on the repo.',
  event: 'member',
  subtype: ACTION('added, edited, removed'),
});

export const gollumEvent = webhookTrigger({
  key: 'gollum',
  displayName: 'Wiki Page Updated',
  description: 'Triggers when a wiki (Gollum) page is created or updated.',
  event: 'gollum',
});

export const workflowRunEvent = webhookTrigger({
  key: 'workflow_run',
  displayName: 'Workflow Run',
  description:
    'Triggers when a GitHub Actions workflow run is requested, in progress, or completed.',
  event: 'workflow_run',
  subtype: ACTION('requested, in_progress, completed'),
});

export const discussionEvent = webhookTrigger({
  key: 'discussion',
  displayName: 'Discussion Activity',
  description:
    'Triggers on discussion activity (created, answered, edited, etc.). Requires Discussions enabled.',
  event: 'discussion',
  subtype: ACTION(
    'created, edited, deleted, answered, category_changed, closed, reopened, labeled',
  ),
});

export const deploymentStatusEvent = webhookTrigger({
  key: 'deployment_status',
  displayName: 'Deployment Status',
  description: 'Triggers when a deployment status is created (success, failure, pending, etc.).',
  event: 'deployment_status',
});

export const statusEvent = webhookTrigger({
  key: 'status',
  displayName: 'Commit Status',
  description: 'Triggers when the status of a Git commit changes (e.g. a CI check reports).',
  event: 'status',
  // `status` has no `action`; it carries `state` (pending|success|failure|error).
  subtype: {
    field: 'state',
    title: 'State',
    payloadKey: 'state',
    values: 'pending, success, failure, error',
  },
});

export const githubTriggers = [
  pushEvent,
  createRefEvent,
  deleteRefEvent,
  issueEvent,
  issueCommentEvent,
  commitCommentEvent,
  pullRequestEvent,
  pullRequestReviewEvent,
  pullRequestReviewCommentEvent,
  releaseEvent,
  labelEvent,
  milestoneEvent,
  forkEvent,
  starEvent,
  memberEvent,
  gollumEvent,
  workflowRunEvent,
  discussionEvent,
  deploymentStatusEvent,
  statusEvent,
] as const;
