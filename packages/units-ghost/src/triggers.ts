/**
 * Ghost webhook triggers.
 *
 * At deploy time the platform calls `register()`, which creates a webhook via
 * the Admin API (`POST /webhooks/`, docs.ghost.org/admin-api) pointing at the
 * flow's `/hooks/<publicId>` URL and subscribed to a single Ghost event. The
 * webhook is auto-associated with our Custom Integration because we authenticate
 * with that integration's Admin API key, so no `integration_id` is needed.
 * `unregister()` issues `DELETE /webhooks/{id}/` (204 on success).
 *
 * Ghost does NOT sign webhook payloads (the docs document only event + target
 * URL, with a 2xx response marking success — no signature header). So these
 * triggers omit `verify()`; the platform relies on the unguessable `publicId`
 * URL as the credential, which it explicitly supports.
 *
 * Webhook payloads use a `{ <resource>: { current, previous } }` envelope, so
 * `fetchSamples` shapes recent Admin API records the same way for the Test panel.
 */
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { TriggerSampleContext, WebhookLifecycleContext, WebhookRegistration } from '@ncb/sdk';
import { adminCreds, adminHeaders, type GhostConnection } from './ghost.js';
import { memberSample, pageSample, postSample, tagSample } from './schemas.js';

// ─── Webhook lifecycle ──────────────────────────────────────────────────────

function makeRegister(event: string) {
  return async (ctx: WebhookLifecycleContext<GhostConnection>): Promise<WebhookRegistration> => {
    const { token, base } = adminCreds(ctx.connection);
    const res = await ctx.fetch(`${base}/webhooks/`, {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify({
        webhooks: [
          {
            event,
            target_url: ctx.callbackUrl,
            name: `Workflows ${event} (${ctx.publicId.slice(0, 8)})`,
          },
        ],
      }),
    });
    if (res.status < 200 || res.status >= 300) {
      const text = await res.text();
      throw new Error(`Ghost webhook create failed (${String(res.status)}): ${text.slice(0, 300)}`);
    }
    const body = await res.json<{ webhooks?: { id?: string }[] }>();
    const id = body.webhooks?.[0]?.id;
    if (!id) throw new Error('Ghost: webhook create response missing webhooks[0].id');
    return { externalId: id, externalUri: `${base}/webhooks/${id}/` };
  };
}

async function unregister(
  ctx: WebhookLifecycleContext<GhostConnection> & {
    externalId: string;
    externalUri: string | null;
  },
): Promise<void> {
  const { token, base } = adminCreds(ctx.connection);
  const uri = ctx.externalUri ?? `${base}/webhooks/${ctx.externalId}/`;
  const res = await ctx.fetch(uri, { method: 'DELETE', headers: adminHeaders(token, false) });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`Ghost webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

// ─── Samples ────────────────────────────────────────────────────────────────
//
// Wrap recent records in the same `{ <key>: { current, previous } }` envelope
// Ghost uses for webhook delivery, so the Test panel mirrors live payloads.

function makeSamples(resource: 'posts' | 'pages' | 'members' | 'tags', envelopeKey: string) {
  return async (ctx: TriggerSampleContext<GhostConnection>): Promise<unknown[]> => {
    const { token, base } = adminCreds(ctx.connection);
    const res = await ctx.fetch(`${base}/${resource}/?limit=3`, {
      headers: adminHeaders(token, false),
    });
    if (res.status < 200 || res.status >= 300) return [];
    const body = await res.json<Record<string, unknown[]>>();
    const items = body[resource] ?? [];
    return items.slice(0, 3).map((current) => ({ [envelopeKey]: { current, previous: {} } }));
  };
}

// ─── Trigger factory ──────────────────────────────────────────────────────

function webhookTrigger(args: {
  key: string;
  displayName: string;
  description: string;
  event: string;
  sampleSchema: z.ZodTypeAny;
  samples?: () => (ctx: TriggerSampleContext<GhostConnection>) => Promise<unknown[]>;
}) {
  return defineTrigger<z.ZodTypeAny, GhostConnection>({
    key: args.key,
    displayName: args.displayName,
    description: args.description,
    type: 'webhook',
    setupEventLabel: 'Event',
    register: makeRegister(args.event),
    unregister,
    ...(args.samples ? { fetchSamples: args.samples() } : {}),
    sampleSchema: args.sampleSchema,
  });
}

// ─── Triggers (event names verified against docs.ghost.org/webhooks) ──────────

export const postPublished = webhookTrigger({
  key: 'post_published',
  displayName: 'Post Published',
  description: 'Triggers when a post is published.',
  event: 'post.published',
  sampleSchema: postSample,
  samples: () => makeSamples('posts', 'post'),
});

export const postScheduled = webhookTrigger({
  key: 'post_scheduled',
  displayName: 'Post Scheduled',
  description: 'Triggers when a post is scheduled for publication.',
  event: 'post.scheduled',
  sampleSchema: postSample,
  samples: () => makeSamples('posts', 'post'),
});

export const postCreated = webhookTrigger({
  key: 'post_created',
  displayName: 'Post Created',
  description: 'Triggers when a post is created (any status).',
  event: 'post.added',
  sampleSchema: postSample,
  samples: () => makeSamples('posts', 'post'),
});

export const postUpdated = webhookTrigger({
  key: 'post_updated',
  displayName: 'Published Post Updated',
  description: 'Triggers when an already-published post is edited.',
  event: 'post.published.edited',
  sampleSchema: postSample,
  samples: () => makeSamples('posts', 'post'),
});

export const postDeleted = webhookTrigger({
  key: 'post_deleted',
  displayName: 'Post Deleted',
  description: 'Triggers when a post is deleted.',
  event: 'post.deleted',
  sampleSchema: postSample,
  samples: () => makeSamples('posts', 'post'),
});

export const pagePublished = webhookTrigger({
  key: 'page_published',
  displayName: 'Page Published',
  description: 'Triggers when a page is published.',
  event: 'page.published',
  sampleSchema: pageSample,
  samples: () => makeSamples('pages', 'page'),
});

export const memberCreated = webhookTrigger({
  key: 'member_created',
  displayName: 'Member Created',
  description: 'Triggers when a new member signs up or is added.',
  event: 'member.added',
  sampleSchema: memberSample,
  samples: () => makeSamples('members', 'member'),
});

export const memberUpdated = webhookTrigger({
  key: 'member_updated',
  displayName: 'Member Updated',
  description: 'Triggers when a member is updated.',
  event: 'member.edited',
  sampleSchema: memberSample,
  samples: () => makeSamples('members', 'member'),
});

export const memberDeleted = webhookTrigger({
  key: 'member_deleted',
  displayName: 'Member Deleted',
  description: 'Triggers when a member is deleted.',
  event: 'member.deleted',
  sampleSchema: memberSample,
  samples: () => makeSamples('members', 'member'),
});

export const tagCreated = webhookTrigger({
  key: 'tag_created',
  displayName: 'Tag Created',
  description: 'Triggers when a tag is created.',
  event: 'tag.added',
  sampleSchema: tagSample,
  samples: () => makeSamples('tags', 'tag'),
});

export const siteChanged = webhookTrigger({
  key: 'site_changed',
  displayName: 'Site Changed',
  description: 'Triggers when site content changes (e.g. a rebuild signal).',
  event: 'site.changed',
  sampleSchema: z.unknown(),
});

export const ghostTriggers = [
  postPublished,
  postScheduled,
  postCreated,
  postUpdated,
  postDeleted,
  pagePublished,
  memberCreated,
  memberUpdated,
  memberDeleted,
  tagCreated,
  siteChanged,
] as const;
