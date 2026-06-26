/**
 * Typeform webhook triggers (isolated scope: one webhook per flow+form).
 *
 * Typeform webhooks are per-form and created via an idempotent upsert keyed by a
 * caller-chosen `tag`:
 *   PUT    /forms/{form_id}/webhooks/{tag}
 *   DELETE /forms/{form_id}/webhooks/{tag}
 * We use this trigger's stable `publicId` to derive the tag, so re-deploying
 * upserts the same webhook in place. The signing `secret` is caller-set (Typeform
 * never returns it), so we generate one, persist it as the signing key, and
 * verify the `Typeform-Signature` header (`sha256=<base64 HMAC-SHA256>` over the
 * raw body) with the SDK's `verifyHmac`.
 *
 * Docs:
 *   - Create/Update:  https://www.typeform.com/developers/webhooks/reference/create-or-update-webhook/
 *   - Signature:      https://www.typeform.com/developers/webhooks/secure-your-webhooks/
 *   - Payload:        https://www.typeform.com/developers/webhooks/example-payload/
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { assertOk, defineTrigger, verifyHmac } from '@ncb/sdk';
import type {
  TriggerSampleContext,
  WebhookLifecycleContext,
  WebhookRegistration,
  WebhookVerifyContext,
} from '@ncb/sdk';
import { TYPEFORM_API, loadFormOptions, tfHeaders } from './typeform.js';

const MANAGE_SCOPES = ['webhooks:write'] as const;

const formInput = z.object({
  form_id: z.string().meta({
    title: 'Form',
    description: 'The Typeform form to watch for submissions.',
  }),
});

/** Derive a stable, Typeform-safe webhook tag from the trigger's publicId. */
function tagFor(publicId: string): string {
  return `workflows_${publicId.slice(0, 32)}`;
}

function webhookUri(formId: string, tag: string): string {
  return `${TYPEFORM_API}/forms/${encodeURIComponent(formId)}/webhooks/${encodeURIComponent(tag)}`;
}

function makeRegister(eventType: string) {
  return async (ctx: WebhookLifecycleContext): Promise<WebhookRegistration> => {
    const formId = ctx.nodeInputs.form_id;
    if (typeof formId !== 'string' || !formId) {
      throw new Error('Select a form for this trigger before deploying.');
    }
    const tag = tagFor(ctx.publicId);
    const secret = randomBytes(32).toString('hex');
    const res = await ctx.fetch(webhookUri(formId, tag), {
      method: 'PUT',
      headers: tfHeaders(ctx.connection),
      body: JSON.stringify({
        url: ctx.callbackUrl,
        enabled: true,
        event_types: { [eventType]: true },
        secret,
      }),
    });
    await assertOk(res, { provider: 'Typeform', action: 'create webhook' });
    return {
      externalId: tag,
      externalUri: webhookUri(formId, tag),
      // Caller-set secret — Typeform never echoes it back, so persist ours.
      signingKey: secret,
    };
  };
}

async function unregister(
  ctx: WebhookLifecycleContext & { externalId: string; externalUri: string | null },
): Promise<void> {
  const formId = ctx.nodeInputs.form_id;
  const uri =
    ctx.externalUri ??
    (typeof formId === 'string' && formId ? webhookUri(formId, ctx.externalId) : null);
  if (!uri) return;
  const res = await ctx.fetch(uri, { method: 'DELETE', headers: tfHeaders(ctx.connection) });
  if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
  const text = await res.text();
  throw new Error(`Typeform webhook delete failed (${String(res.status)}): ${text.slice(0, 300)}`);
}

/**
 * Verify `Typeform-Signature: sha256=<base64>` — HMAC-SHA256 of the raw body,
 * base64-encoded. The SDK helper throws on mismatch; we translate to a boolean.
 */
function verify(ctx: WebhookVerifyContext): boolean {
  if (!ctx.signingKey) return false;
  const header = ctx.headers['typeform-signature'];
  if (!header?.startsWith('sha256=')) return false;
  try {
    verifyHmac({
      secret: ctx.signingKey,
      body: ctx.rawBody,
      signature: header.slice('sha256='.length),
      algorithm: 'sha256',
      encoding: 'base64',
    });
    return true;
  } catch {
    return false;
  }
}

/** Each delivery carries a unique `event_id`; redeliveries reuse it → dedupe. */
function dedupeKey(payload: unknown): string | null {
  const id = (payload as { event_id?: unknown } | null)?.event_id;
  return typeof id === 'string' ? id : null;
}

/**
 * Pull recent real responses shaped like the webhook envelope so "Test" uses
 * live data. Docs: https://www.typeform.com/developers/responses/reference/retrieve-responses/
 */
function makeSamples(eventType: string) {
  return async (ctx: TriggerSampleContext): Promise<unknown[]> => {
    const formId = ctx.nodeInputs.form_id;
    if (typeof formId !== 'string' || !formId) return [];
    const res = await ctx.fetch(
      `${TYPEFORM_API}/forms/${encodeURIComponent(formId)}/responses?page_size=3`,
      { headers: tfHeaders(ctx.connection) },
    );
    if (res.status < 200 || res.status >= 300) return [];
    const body = await res.json<{ items?: Record<string, unknown>[] }>();
    return (body.items ?? []).slice(0, 3).map((item) => ({
      event_id: typeof item.token === 'string' ? item.token : 'sample',
      event_type: eventType,
      form_response: { form_id: formId, ...item },
    }));
  };
}

function webhookTrigger(args: {
  key: string;
  displayName: string;
  description: string;
  eventType: string;
}) {
  return defineTrigger<z.ZodTypeAny, unknown>({
    key: args.key,
    displayName: args.displayName,
    description: args.description,
    type: 'webhook',
    setupEventLabel: 'Trigger',
    inputs: formInput,
    loadOptions: { form_id: loadFormOptions },
    manageScopes: [...MANAGE_SCOPES],
    register: makeRegister(args.eventType),
    unregister,
    verify,
    dedupeKey,
    fetchSamples: makeSamples(args.eventType),
    sampleSchema: z.unknown(),
  });
}

export const newResponse = webhookTrigger({
  key: 'new_response',
  displayName: 'New Response',
  description: 'Triggers when a form submission is completed.',
  eventType: 'form_response',
});

export const partialResponse = webhookTrigger({
  key: 'partial_response',
  displayName: 'New Partial Response',
  description: 'Triggers when a respondent partially completes the form (form_response_partial).',
  eventType: 'form_response_partial',
});

export const typeformTriggers = [newResponse, partialResponse] as const;
