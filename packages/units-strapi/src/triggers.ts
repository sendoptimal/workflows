/**
 * Strapi webhook triggers (catch-hook model).
 *
 * Strapi webhooks are configured in the Strapi admin (Settings → Webhooks) and
 * have NO management API (https://docs.strapi.io/cms/backend-customization/webhooks),
 * so these triggers do not `register()` — the builder surfaces the unguessable
 * `/hooks/<publicId>` URL for the user to paste into Strapi's webhook settings,
 * exactly like a Zapier "Catch Hook". Strapi does not sign payloads, so there is
 * no `verify()`; the unguessable URL is the credential.
 *
 * Entry payloads look like `{ event, createdAt, model, uid, entry }`; the
 * optional `model` input lets a flow fire only for one content type.
 */
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';

const withModelFilter = z.object({
  model: z.string().optional().meta({
    title: 'Content type',
    description:
      'Only fire for this content type (its singular name or uid, e.g. "article"). Leave empty for all.',
  }),
});

/** Drop events whose model/uid doesn't match the configured content type. */
const modelFilter = ({
  payload,
  nodeInputs,
}: {
  payload: unknown;
  nodeInputs: Record<string, unknown>;
}): boolean => {
  const want = nodeInputs.model;
  if (!want || typeof want !== 'string') return true;
  const p = payload as { model?: unknown; uid?: unknown } | null;
  return p?.model === want || p?.uid === want;
};

function entryTrigger(key: string, displayName: string, description: string) {
  return defineTrigger<z.ZodTypeAny>({
    key,
    displayName,
    description,
    type: 'webhook',
    setupEventLabel: 'Event',
    inputs: withModelFilter,
    filter: modelFilter,
    sampleSchema: z.unknown(),
  });
}

function mediaTrigger(key: string, displayName: string, description: string) {
  return defineTrigger<z.ZodTypeAny>({
    key,
    displayName,
    description,
    type: 'webhook',
    setupEventLabel: 'Event',
    sampleSchema: z.unknown(),
  });
}

// ─── Entry events (names verified against docs.strapi.io v5 webhooks) ─────────

export const entryCreated = entryTrigger(
  'entry_created',
  'Entry Created',
  'Triggers when an entry is created (entry.create).',
);
export const entryUpdated = entryTrigger(
  'entry_updated',
  'Entry Updated',
  'Triggers when an entry is updated (entry.update).',
);
export const entryDeleted = entryTrigger(
  'entry_deleted',
  'Entry Deleted',
  'Triggers when an entry is deleted (entry.delete).',
);
export const entryPublished = entryTrigger(
  'entry_published',
  'Entry Published',
  'Triggers when an entry is published (entry.publish).',
);
export const entryUnpublished = entryTrigger(
  'entry_unpublished',
  'Entry Unpublished',
  'Triggers when an entry is unpublished (entry.unpublish).',
);

// ─── Media events ─────────────────────────────────────────────────────────

export const mediaCreated = mediaTrigger(
  'media_created',
  'Media Created',
  'Triggers when a media asset is uploaded (media.create).',
);
export const mediaUpdated = mediaTrigger(
  'media_updated',
  'Media Updated',
  'Triggers when a media asset is updated (media.update).',
);
export const mediaDeleted = mediaTrigger(
  'media_deleted',
  'Media Deleted',
  'Triggers when a media asset is deleted (media.delete).',
);

export const strapiTriggers = [
  entryCreated,
  entryUpdated,
  entryDeleted,
  entryPublished,
  entryUnpublished,
  mediaCreated,
  mediaUpdated,
  mediaDeleted,
] as const;
