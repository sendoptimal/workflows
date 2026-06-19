/**
 * Shared Ghost resource schemas.
 *
 * These describe the common fields of Ghost's `member`, `post`/`page` and
 * `user` (author) objects so the builder's VariablePicker can suggest output
 * fields. They are ALL `.passthrough()` (loose): the engine stores
 * `outputs.safeParse(...).data`, and a plain `z.object` strips unknown keys —
 * which would silently drop the many Ghost fields we don't enumerate. Loose
 * objects keep every field while still giving typed hints for the picker.
 *
 * `.describe()` (not `.meta`) is correct on OUTPUT/sample fields — those
 * descriptions feed the VariablePicker preview.
 */
import { z } from 'zod';

/** A Ghost member (https://docs.ghost.org/admin-api/#members). */
export const memberObject = z
  .object({
    id: z.string().describe('Unique member ID'),
    uuid: z.string().optional().describe('Member UUID'),
    email: z.string().describe('Member email address'),
    name: z.string().nullable().optional().describe('Member full name'),
    note: z.string().nullable().optional().describe('Internal note'),
    status: z.string().optional().describe('free, paid or comped'),
    subscribed: z.boolean().optional().describe('Subscribed to email newsletters'),
    labels: z.array(z.unknown()).optional().describe('Attached labels'),
    created_at: z.string().optional().describe('When the member was created (ISO 8601)'),
    updated_at: z.string().nullable().optional().describe('When the member was last updated'),
  })
  .passthrough();

/** A Ghost post or page (same shape). */
export const postObject = z
  .object({
    id: z.string().describe('Unique post ID'),
    uuid: z.string().optional().describe('Post UUID'),
    title: z.string().nullable().optional().describe('Post title'),
    slug: z.string().optional().describe('URL slug'),
    status: z.string().optional().describe('draft, published or scheduled'),
    html: z.string().nullable().optional().describe('Rendered HTML body'),
    url: z.string().nullable().optional().describe('Public URL'),
    excerpt: z.string().nullable().optional().describe('Auto or custom excerpt'),
    custom_excerpt: z.string().nullable().optional().describe('Custom excerpt'),
    feature_image: z.string().nullable().optional().describe('Feature image URL'),
    featured: z.boolean().optional().describe('Whether the post is featured'),
    visibility: z.string().optional().describe('public, members or paid'),
    published_at: z.string().nullable().optional().describe('Publish time (ISO 8601)'),
    created_at: z.string().optional().describe('Creation time (ISO 8601)'),
    updated_at: z.string().nullable().optional().describe('Last update time (ISO 8601)'),
    tags: z.array(z.unknown()).optional().describe('Attached tags'),
    authors: z.array(z.unknown()).optional().describe('Post authors'),
  })
  .passthrough();

/** A Ghost author/user (https://docs.ghost.org/admin-api/#users). */
export const authorObject = z
  .object({
    id: z.string().describe('Unique author/user ID'),
    name: z.string().optional().describe('Author display name'),
    slug: z.string().optional().describe('URL slug'),
    email: z.string().nullable().optional().describe('Author email address'),
    profile_image: z.string().nullable().optional().describe('Profile image URL'),
    bio: z.string().nullable().optional().describe('Author bio'),
    url: z.string().nullable().optional().describe('Public author page URL'),
    created_at: z.string().optional().describe('Creation time (ISO 8601)'),
  })
  .passthrough();

/** A minimal Ghost tag, used for the tag-created sample. */
export const tagObject = z
  .object({
    id: z.string().describe('Unique tag ID'),
    name: z.string().optional().describe('Tag name'),
    slug: z.string().optional().describe('URL slug'),
  })
  .passthrough();

/**
 * Ghost delivers webhooks as `{ <resource>: { current, previous } }`. These
 * envelope schemas type the Test panel / picker for each trigger so it still
 * shows fields even when no real sample could be fetched.
 */
function envelope<K extends string, T extends z.ZodTypeAny>(key: K, inner: T) {
  return z.object({
    [key]: z.object({
      current: inner.describe('The resource in its current state'),
      previous: z.unknown().optional().describe('Changed fields prior values (edits only)'),
    }),
  });
}

export const memberSample = envelope('member', memberObject);
export const postSample = envelope('post', postObject);
export const pageSample = envelope('page', postObject);
export const tagSample = envelope('tag', tagObject);

// ─── Action output schemas ───────────────────────────────────────────────────

/** Output of the create/update/get member actions: the member itself. */
export const memberOutput = memberObject;
export const memberListOutput = z
  .object({ members: z.array(memberObject), meta: z.unknown().optional() })
  .passthrough();

export const postOutput = postObject;
export const postListOutput = z
  .object({ posts: z.array(postObject), meta: z.unknown().optional() })
  .passthrough();

/** Search outputs: a `found` flag plus the record (null when not found). */
export const findMemberOutput = z.object({
  found: z.boolean().describe('Whether a matching member was found'),
  member: memberObject.nullable().describe('The matched member, or null'),
});
export const findAuthorOutput = z.object({
  found: z.boolean().describe('Whether a matching author was found'),
  author: authorObject.nullable().describe('The matched author, or null'),
});
