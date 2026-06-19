/**
 * Ghost actions. Each unit mints a fresh Admin API JWT from the connection and
 * calls the Ghost Admin API (https://docs.ghost.org/admin-api). Ghost wraps
 * resources in a single-element array envelope, e.g. `{ members: [ {...} ] }`,
 * and requires `?source=html` when posting `html` content.
 *
 * Every call goes through `readJson` (assertOk + parse) so a Ghost error becomes
 * a clean failure instead of a silent error-body "success"; single-resource
 * actions then unwrap the envelope via `firstOf` and return typed output.
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { adminCreds, adminHeaders, firstOf, readJson } from './ghost.js';
import {
  findAuthorOutput,
  findMemberOutput,
  memberListOutput,
  memberOutput,
  postListOutput,
  postOutput,
} from './schemas.js';

/** Map a list of label/tag names to Ghost's `[{ name }]` shape. */
function named(names?: string[]): { name: string }[] | undefined {
  return names && names.length > 0 ? names.map((name) => ({ name })) : undefined;
}

/** Quote a value for a Ghost NQL filter, escaping embedded single quotes. */
function nqlValue(value: string): string {
  return `'${value.replace(/'/g, "\\'")}'`;
}

// ─── Members ──────────────────────────────────────────────────────────────

export const createMember = defineUnit({
  key: 'create_member',
  displayName: 'Create Member',
  description: 'Create a new member on your Ghost site.',
  category: 'data',
  version: 1,
  auth: { type: 'adminApi', required: true },
  inputs: z.object({
    email: z.string().email().meta({
      title: 'Email',
      description: "The member's email address.",
    }),
    name: z.string().optional().meta({
      title: 'Name',
      description: "The member's full name.",
    }),
    note: z.string().optional().meta({
      title: 'Note',
      description: 'An internal note about this member (not shown to the member).',
    }),
    labels: z.array(z.string()).optional().meta({
      title: 'Labels',
      description: 'Label names to attach to the member.',
    }),
  }),
  outputs: memberOutput,
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const member: Record<string, unknown> = { email: ctx.inputs.email };
    if (ctx.inputs.name) member.name = ctx.inputs.name;
    if (ctx.inputs.note) member.note = ctx.inputs.note;
    const labels = named(ctx.inputs.labels);
    if (labels) member.labels = labels;

    const res = await ctx.fetch(`${base}/members/`, {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify({ members: [member] }),
    });
    const body = await readJson<Record<string, unknown>>(res, 'create member');
    return firstOf(body, 'members');
  },
});

export const updateMember = defineUnit({
  key: 'update_member',
  displayName: 'Update Member',
  description: 'Update an existing member by id.',
  category: 'data',
  version: 1,
  auth: { type: 'adminApi', required: true },
  inputs: z.object({
    memberId: z.string().meta({
      title: 'Member',
      description:
        'The unique ID of the member to update (use Find Member to look it up by email).',
    }),
    email: z.string().email().optional().meta({
      title: 'Email',
      description: "The member's new email address.",
    }),
    name: z.string().optional().meta({
      title: 'Name',
      description: "The member's full name.",
    }),
    note: z.string().optional().meta({
      title: 'Note',
      description: 'An internal note about this member (not shown to the member).',
    }),
    labels: z.array(z.string()).optional().meta({
      title: 'Labels',
      description: 'Label names to attach to the member.',
    }),
  }),
  outputs: memberOutput,
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const member: Record<string, unknown> = {};
    if (ctx.inputs.email) member.email = ctx.inputs.email;
    if (ctx.inputs.name) member.name = ctx.inputs.name;
    if (ctx.inputs.note) member.note = ctx.inputs.note;
    const labels = named(ctx.inputs.labels);
    if (labels) member.labels = labels;

    const res = await ctx.fetch(`${base}/members/${encodeURIComponent(ctx.inputs.memberId)}/`, {
      method: 'PUT',
      headers: adminHeaders(token),
      body: JSON.stringify({ members: [member] }),
    });
    const body = await readJson<Record<string, unknown>>(res, 'update member');
    return firstOf(body, 'members');
  },
});

export const getMember = defineUnit({
  key: 'get_member',
  displayName: 'Get Member',
  description: 'Retrieve a member by id.',
  category: 'data',
  version: 1,
  auth: { type: 'adminApi', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    memberId: z.string().meta({
      title: 'Member',
      description: 'The unique ID of the member to retrieve.',
    }),
  }),
  outputs: memberOutput,
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const res = await ctx.fetch(`${base}/members/${encodeURIComponent(ctx.inputs.memberId)}/`, {
      headers: adminHeaders(token, false),
    });
    const body = await readJson<Record<string, unknown>>(res, 'get member');
    return firstOf(body, 'members');
  },
});

export const findMember = defineUnit({
  key: 'find_member',
  displayName: 'Find Member',
  description: 'Find a member by email address. Returns whether one was found and the member.',
  category: 'data',
  version: 1,
  auth: { type: 'adminApi', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    email: z.string().email().meta({
      title: 'Email',
      description: 'The email address of the member to find.',
    }),
  }),
  outputs: findMemberOutput,
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const params = new URLSearchParams({
      filter: `email:${nqlValue(ctx.inputs.email)}`,
      limit: '1',
    });
    const res = await ctx.fetch(`${base}/members/?${params.toString()}`, {
      headers: adminHeaders(token, false),
    });
    const body = await readJson<{ members?: z.infer<typeof memberOutput>[] }>(res, 'find member');
    const member = body.members?.[0] ?? null;
    return { found: member !== null, member };
  },
});

export const listMembers = defineUnit({
  key: 'list_members',
  displayName: 'List Members',
  description: 'List members, most recent first.',
  category: 'data',
  version: 1,
  auth: { type: 'adminApi', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    limit: z.number().int().min(1).max(100).default(15).meta({
      title: 'Limit',
      description: 'Maximum number of members to return (1–100).',
    }),
  }),
  outputs: memberListOutput,
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const params = new URLSearchParams({ limit: String(ctx.inputs.limit) });
    const res = await ctx.fetch(`${base}/members/?${params.toString()}`, {
      headers: adminHeaders(token, false),
    });
    return readJson(res, 'list members');
  },
});

// ─── Authors ──────────────────────────────────────────────────────────────

export const findAuthor = defineUnit({
  key: 'find_author',
  displayName: 'Find Author',
  description: 'Find an author (Ghost user) by email address or slug.',
  category: 'data',
  version: 1,
  auth: { type: 'adminApi', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    email: z.string().email().optional().meta({
      title: 'Email',
      description: "The author's email address. Provide this or a slug.",
    }),
    slug: z.string().optional().meta({
      title: 'Slug',
      description: "The author's URL slug, e.g. 'jane'. Provide this or an email.",
    }),
  }),
  outputs: findAuthorOutput,
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const clauses: string[] = [];
    if (ctx.inputs.email) clauses.push(`email:${nqlValue(ctx.inputs.email)}`);
    if (ctx.inputs.slug) clauses.push(`slug:${nqlValue(ctx.inputs.slug)}`);
    if (clauses.length === 0) {
      throw new Error('Find Author needs an email or a slug to search by.');
    }
    // Multiple clauses are ANDed; a single clause is the common case.
    const params = new URLSearchParams({ filter: clauses.join('+'), limit: '1' });
    const res = await ctx.fetch(`${base}/users/?${params.toString()}`, {
      headers: adminHeaders(token, false),
    });
    type Author = NonNullable<z.infer<typeof findAuthorOutput>['author']>;
    const body = await readJson<{ users?: Author[] }>(res, 'find author');
    const author = body.users?.[0] ?? null;
    return { found: author !== null, author };
  },
});

// ─── Posts ────────────────────────────────────────────────────────────────

export const createPost = defineUnit({
  key: 'create_post',
  displayName: 'Create Post',
  description: 'Create a post. Pass HTML for the body; set status to publish immediately.',
  category: 'data',
  version: 1,
  auth: { type: 'adminApi', required: true },
  inputs: z.object({
    title: z.string().meta({
      title: 'Title',
      description: 'The headline of the post.',
    }),
    html: z.string().optional().meta({
      title: 'Content (HTML)',
      description: 'The body of the post, written as HTML.',
    }),
    status: z.enum(['draft', 'published', 'scheduled']).default('draft').meta({
      title: 'Status',
      description: 'Whether to save as a draft, publish immediately, or schedule the post.',
    }),
    publishedAt: z
      .string()
      .datetime()
      .optional()
      .meta({
        title: 'Publish Date',
        description:
          'ISO 8601 date-time (e.g. 2026-07-01T09:00:00.000Z). Required when Status is ' +
          'Scheduled and must be in the future; optional back-date for published posts.',
      }),
    tags: z.array(z.string()).optional().meta({
      title: 'Tags',
      description: 'Tag names to attach to the post.',
    }),
    excerpt: z.string().optional().meta({
      title: 'Excerpt',
      description: 'A short custom summary shown in previews and listings.',
    }),
    featured: z.boolean().default(false).meta({
      title: 'Featured',
      description: 'Mark this post as featured.',
    }),
  }),
  outputs: postOutput,
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const post: Record<string, unknown> = {
      title: ctx.inputs.title,
      status: ctx.inputs.status,
      featured: ctx.inputs.featured,
    };
    if (ctx.inputs.html) post.html = ctx.inputs.html;
    if (ctx.inputs.excerpt) post.custom_excerpt = ctx.inputs.excerpt;
    const tags = named(ctx.inputs.tags);
    if (tags) post.tags = tags;

    // Ghost rejects a scheduled post without a future `published_at`. Catch the
    // missing date here so the author gets a clear message instead of a 422.
    if (ctx.inputs.status === 'scheduled' && !ctx.inputs.publishedAt) {
      throw new Error('A future Publish Date is required when Status is Scheduled.');
    }
    if (ctx.inputs.publishedAt) post.published_at = ctx.inputs.publishedAt;

    // `?source=html` tells Ghost to convert the `html` field into its native
    // Lexical format (docs.ghost.org/admin-api — Source HTML).
    const res = await ctx.fetch(`${base}/posts/?source=html`, {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify({ posts: [post] }),
    });
    const body = await readJson<Record<string, unknown>>(res, 'create post');
    return firstOf(body, 'posts');
  },
});

export const listPosts = defineUnit({
  key: 'list_posts',
  displayName: 'List Posts',
  description: 'List posts, most recent first.',
  category: 'data',
  version: 1,
  auth: { type: 'adminApi', required: true },
  retry: { maxAttempts: 3, backoffMs: 250 },
  inputs: z.object({
    limit: z.number().int().min(1).max(100).default(15).meta({
      title: 'Limit',
      description: 'Maximum number of posts to return (1–100).',
    }),
    status: z.enum(['all', 'draft', 'published', 'scheduled']).default('all').meta({
      title: 'Status',
      description: 'Filter posts by status, or choose All to include every status.',
    }),
  }),
  outputs: postListOutput,
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const params = new URLSearchParams({ limit: String(ctx.inputs.limit), formats: 'html' });
    if (ctx.inputs.status !== 'all') params.set('filter', `status:${ctx.inputs.status}`);
    const res = await ctx.fetch(`${base}/posts/?${params.toString()}`, {
      headers: adminHeaders(token, false),
    });
    return readJson(res, 'list posts');
  },
});

export const ghostUnits = [
  createMember,
  updateMember,
  getMember,
  findMember,
  listMembers,
  findAuthor,
  createPost,
  listPosts,
] as const;
