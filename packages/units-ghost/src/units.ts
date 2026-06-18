/**
 * Ghost actions. Each unit mints a fresh Admin API JWT from the connection and
 * calls the Ghost Admin API (https://docs.ghost.org/admin-api). Ghost wraps
 * resources in a single-element array envelope, e.g. `{ members: [ {...} ] }`,
 * and requires `?source=html` when posting `html` content.
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { adminCreds, adminHeaders } from './ghost.js';

/** Map a list of label/tag names to Ghost's `[{ name }]` shape. */
function named(names?: string[]): { name: string }[] | undefined {
  return names && names.length > 0 ? names.map((name) => ({ name })) : undefined;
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
    email: z.string().email(),
    name: z.string().optional(),
    note: z.string().optional(),
    labels: z.array(z.string()).optional().describe('Label names to attach to the member.'),
  }),
  outputs: z.unknown(),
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
    return res.json();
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
    memberId: z.string().describe('The member id to update.'),
    email: z.string().email().optional(),
    name: z.string().optional(),
    note: z.string().optional(),
    labels: z.array(z.string()).optional(),
  }),
  outputs: z.unknown(),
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
    return res.json();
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
  inputs: z.object({ memberId: z.string() }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const res = await ctx.fetch(`${base}/members/${encodeURIComponent(ctx.inputs.memberId)}/`, {
      headers: adminHeaders(token, false),
    });
    return res.json();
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
  inputs: z.object({ limit: z.number().int().min(1).max(100).default(15) }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const params = new URLSearchParams({ limit: String(ctx.inputs.limit) });
    const res = await ctx.fetch(`${base}/members/?${params.toString()}`, {
      headers: adminHeaders(token, false),
    });
    return res.json();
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
    title: z.string(),
    html: z.string().optional().describe('Post body as HTML.'),
    status: z.enum(['draft', 'published', 'scheduled']).default('draft'),
    tags: z.array(z.string()).optional().describe('Tag names to attach.'),
    excerpt: z.string().optional(),
    featured: z.boolean().default(false),
  }),
  outputs: z.unknown(),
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

    // `?source=html` tells Ghost to convert the `html` field into its native
    // Lexical format (docs.ghost.org/admin-api — Source HTML).
    const res = await ctx.fetch(`${base}/posts/?source=html`, {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify({ posts: [post] }),
    });
    return res.json();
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
    limit: z.number().int().min(1).max(100).default(15),
    status: z.enum(['all', 'draft', 'published', 'scheduled']).default('all'),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { token, base } = adminCreds(ctx.connection);
    const params = new URLSearchParams({ limit: String(ctx.inputs.limit), formats: 'html' });
    if (ctx.inputs.status !== 'all') params.set('filter', `status:${ctx.inputs.status}`);
    const res = await ctx.fetch(`${base}/posts/?${params.toString()}`, {
      headers: adminHeaders(token, false),
    });
    return res.json();
  },
});

export const ghostUnits = [
  createMember,
  updateMember,
  getMember,
  listMembers,
  createPost,
  listPosts,
] as const;
