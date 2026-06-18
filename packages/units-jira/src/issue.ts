/**
 * Shared "friendly issue" shape + flattening, used by BOTH triggers and the
 * read actions (get_issue / find_issues) so every issue surfaced anywhere in the
 * builder has the same clean, mostly id-free fields (Zapier-style) — `status`,
 * `assignee`, `priority` as human names, `description` as plain text.
 */
import { z } from 'zod';
import { adfToText } from './adf.js';

export const issueSchema = z.object({
  key: z.string(),
  url: z.string(),
  summary: z.string(),
  description: z.string(),
  status: z.string(),
  issue_type: z.string(),
  priority: z.string(),
  assignee: z.string(),
  assignee_email: z.string(),
  assignee_account_id: z.string(),
  reporter: z.string(),
  labels: z.array(z.string()),
  project: z.string(),
  project_key: z.string(),
  created: z.string(),
  updated: z.string(),
});
export type Issue = z.infer<typeof issueSchema>;

/** The Jira fields we request to populate the friendly shape. */
export const ISSUE_FIELDS = [
  'summary',
  'description',
  'status',
  'assignee',
  'reporter',
  'priority',
  'issuetype',
  'project',
  'labels',
  'created',
  'updated',
];

export interface RawIssue {
  key: string;
  fields?: {
    summary?: string;
    description?: unknown;
    created?: string;
    updated?: string;
    labels?: string[];
    status?: { name?: string };
    issuetype?: { name?: string };
    priority?: { name?: string };
    assignee?: { displayName?: string; emailAddress?: string; accountId?: string } | null;
    reporter?: { displayName?: string } | null;
    project?: { name?: string; key?: string };
    comment?: { comments?: RawComment[] };
  };
}

export interface RawComment {
  id?: string;
  author?: { displayName?: string; emailAddress?: string } | null;
  body?: unknown;
  created?: string;
  updated?: string;
}

export function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** Flatten a raw Jira issue to the friendly output shape. */
export function flattenIssue(issue: RawIssue, siteUrl: string): Issue {
  const f = issue.fields ?? {};
  return {
    key: issue.key,
    url: siteUrl ? `${siteUrl}/browse/${issue.key}` : '',
    summary: str(f.summary),
    description: adfToText(f.description).trim(),
    status: str(f.status?.name),
    issue_type: str(f.issuetype?.name),
    priority: str(f.priority?.name),
    assignee: str(f.assignee?.displayName),
    assignee_email: str(f.assignee?.emailAddress),
    assignee_account_id: str(f.assignee?.accountId),
    reporter: str(f.reporter?.displayName),
    labels: Array.isArray(f.labels) ? f.labels : [],
    project: str(f.project?.name),
    project_key: str(f.project?.key),
    created: str(f.created),
    updated: str(f.updated),
  };
}
