/**
 * Fathom webhook triggers (isolated scope: one webhook per flow+trigger).
 *
 * Fathom's public API exposes exactly ONE webhook event — `newMeeting`
 * ("new meeting content ready") — which fires when a meeting's content is ready.
 * Zapier surfaces this as several "New X" cards that differ only by which
 * payload sections they carry; we mirror that with named triggers, each of which
 * registers the same webhook with the relevant documented `include_*` flag(s).
 *
 * (Zapier's "New Highlight" has no webhook include flag in the public API, and
 * "New Download Video" is a private/partner capability not in the public docs —
 * neither is buildable here.)
 *
 * Each registers via `POST /webhooks` pointing at this trigger's
 * `/hooks/<publicId>` URL; Fathom returns a `secret` (whsec_…) persisted as the
 * signing key and replayed into `verify()` (Svix scheme — see svix.ts).
 *
 * Docs:
 *   https://developers.fathom.ai/api-reference/webhooks/create-a-webhook
 *   https://developers.fathom.ai/api-reference/webhook-payloads/new-meeting-content-ready
 */
import { z } from 'zod';
import { assertOk, defineTrigger } from '@ncb/sdk';
import type {
  TriggerSampleContext,
  WebhookLifecycleContext,
  WebhookRegistration,
  WebhookVerifyContext,
} from '@ncb/sdk';
import { FATHOM_API, fhHeaders, fhJsonHeaders } from './fathom.js';
import { verifySvixSignature } from './svix.js';

const MANAGE_SCOPES = ['public_api'] as const;

/** Documented `POST /webhooks` payload include flags. */
interface Includes {
  transcript?: boolean;
  summary?: boolean;
  action_items?: boolean;
  crm_matches?: boolean;
}

const inputs = z.object({
  triggered_for: z
    .enum([
      'my_recordings',
      'shared_external_recordings',
      'my_shared_with_team_recordings',
      'shared_team_recordings',
    ])
    .default('my_recordings')
    .meta({ title: 'Trigger For', description: 'Which recordings should fire this trigger.' }),
  include_crm_matches: z.boolean().default(false).meta({
    title: 'Include CRM Matches',
    description: 'Also include matched CRM contacts/companies/deals in the payload.',
  }),
});

function makeRegister(includes: Includes) {
  return async (ctx: WebhookLifecycleContext): Promise<WebhookRegistration> => {
    const i = ctx.nodeInputs as z.infer<typeof inputs>;
    const res = await ctx.fetch(`${FATHOM_API}/webhooks`, {
      method: 'POST',
      headers: fhJsonHeaders(ctx.connection),
      body: JSON.stringify({
        destination_url: ctx.callbackUrl,
        triggered_for: [i.triggered_for ?? 'my_recordings'],
        include_transcript: Boolean(includes.transcript),
        include_summary: Boolean(includes.summary),
        include_action_items: Boolean(includes.action_items),
        include_crm_matches: Boolean(includes.crm_matches) || (i.include_crm_matches ?? false),
      }),
    });
    await assertOk(res, { provider: 'Fathom', action: 'create webhook' });
    const body = await res.json<{ id?: string; secret?: string }>();
    if (!body.id) throw new Error('Fathom: webhook response missing id');
    return {
      externalId: body.id,
      externalUri: `${FATHOM_API}/webhooks/${body.id}`,
      ...(body.secret ? { signingKey: body.secret } : {}),
    };
  };
}

async function unregister(
  ctx: WebhookLifecycleContext & { externalId: string; externalUri: string | null },
): Promise<void> {
  const uri = ctx.externalUri ?? `${FATHOM_API}/webhooks/${ctx.externalId}`;
  const res = await ctx.fetch(uri, { method: 'DELETE', headers: fhHeaders(ctx.connection) });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`Fathom webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

/** Verify the Svix-scheme signature (webhook-id / webhook-timestamp / webhook-signature). */
function verify(ctx: WebhookVerifyContext): boolean {
  if (!ctx.signingKey) return false;
  const id = ctx.headers['webhook-id'];
  const timestamp = ctx.headers['webhook-timestamp'];
  const signatureHeader = ctx.headers['webhook-signature'];
  if (!id || !timestamp || !signatureHeader) return false;
  return verifySvixSignature({
    secret: ctx.signingKey,
    id,
    timestamp,
    signatureHeader,
    body: new TextDecoder().decode(ctx.rawBody),
  });
}

/**
 * The body carries no event id (event identity is in the `webhook-id` header,
 * unavailable to dedupeKey). Use `recording_id` — one content-ready event per
 * recording — so a redelivery collapses to a single run.
 */
function dedupeKey(payload: unknown): string | null {
  const rid = (payload as { recording_id?: unknown } | null)?.recording_id;
  return typeof rid === 'number' || typeof rid === 'string' ? String(rid) : null;
}

/** Pull recent meetings (same Meeting shape as the payload) for the "Test" step. */
async function fetchSamples(ctx: TriggerSampleContext): Promise<unknown[]> {
  const params = new URLSearchParams({
    include_transcript: 'true',
    include_summary: 'true',
    include_action_items: 'true',
  });
  const res = await ctx.fetch(`${FATHOM_API}/meetings?${params.toString()}`, {
    headers: fhHeaders(ctx.connection),
  });
  if (res.status < 200 || res.status >= 300) return [];
  const body = await res.json<{ items?: unknown[] }>();
  return (body.items ?? []).slice(0, 3);
}

function contentTrigger(args: {
  key: string;
  displayName: string;
  description: string;
  includes: Includes;
}) {
  return defineTrigger<z.ZodTypeAny, unknown>({
    key: args.key,
    displayName: args.displayName,
    description: args.description,
    type: 'webhook',
    setupEventLabel: 'Trigger',
    inputs,
    manageScopes: [...MANAGE_SCOPES],
    register: makeRegister(args.includes),
    unregister,
    verify,
    dedupeKey,
    fetchSamples,
    sampleSchema: z.unknown(),
  });
}

// All ride Fathom's single `newMeeting` webhook; they differ only by which
// payload sections are requested (Zapier presents the same as separate cards).

export const newRecording = contentTrigger({
  key: 'new_recording',
  displayName: 'New Recording',
  description:
    'Triggers when a new meeting recording is ready (with summary, transcript & action items).',
  includes: { summary: true, transcript: true, action_items: true },
});

export const newTranscript = contentTrigger({
  key: 'new_transcript',
  displayName: 'New Transcript',
  description: 'Triggers when a meeting transcript is ready.',
  includes: { transcript: true },
});

export const newAiSummary = contentTrigger({
  key: 'new_ai_summary',
  displayName: 'New AI Summary',
  description: 'Triggers when a meeting AI summary is ready.',
  includes: { summary: true },
});

export const newActionItem = contentTrigger({
  key: 'new_action_item',
  displayName: 'New Action Items',
  description: 'Triggers when a meeting completes and its action items are ready.',
  includes: { action_items: true },
});

export const fathomTriggers = [newRecording, newTranscript, newAiSummary, newActionItem] as const;
