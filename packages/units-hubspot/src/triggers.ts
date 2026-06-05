import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';

/*
 * HubSpot webhooks are APP-LEVEL, not per-account. Unlike Calendly/Pipedrive —
 * where each user's OAuth token creates its own subscription at its own URL via
 * an API call — HubSpot delivers ALL installs' events to a SINGLE app-wide URL
 * configured once in the developer portal (managed with the app's developer
 * key, not a user token), and signs them with the APP CLIENT SECRET
 * (`X-HubSpot-Signature-v3`).
 *
 * Therefore these triggers intentionally declare NO `register`/`unregister`:
 * there is nothing to create per-flow with the user's connection. The generic
 * platform treats a register-less webhook as a manual one — it mints the
 * `/hooks/<publicId>` row and relies on the unguessable URL.
 *
 * Proper HubSpot support is a separate pattern (a shared app ingress that
 * fans events in and routes by `portalId`/`hub_id`, verified with the app
 * secret). Tracked as a follow-up; not a per-flow `register()`.
 */

/**
 * Fires when a new contact is created in HubSpot.
 * Webhook variant.
 */
export const contactCreated = defineTrigger({
  key: 'contact_created',
  displayName: 'Contact Created (Webhook)',
  type: 'webhook',
  sampleSchema: z.unknown(),
});

/**
 * Fires when a deal is created in HubSpot.
 * Webhook variant.
 */
export const dealCreated = defineTrigger({
  key: 'deal_created',
  displayName: 'Deal Created (Webhook)',
  type: 'webhook',
  sampleSchema: z.unknown(),
});

// ─── Polling variants ──────────────────────────────────────────────────────

interface HubSpotConnection {
  access_token: string;
}

/**
 * Polling trigger — new contacts via CRM API v3.
 * Uses `createdAt` sorted descending; cursor = ISO timestamp of last seen.
 */
export const newContact = defineTrigger<z.ZodUnknown, HubSpotConnection>({
  key: 'new_contact',
  displayName: 'New Contact (Polling)',
  type: 'polling',
  sampleSchema: z.unknown(),
  dedupeKey: (c) => (c as { id?: string }).id ?? JSON.stringify(c),
  poll: async (
    ctx: PollContext<HubSpotConnection>,
  ): Promise<PollResult<unknown>> => {
    const params = new URLSearchParams({
      limit: '50',
      sort: 'createdate',
      properties: 'email,firstname,lastname,phone,createdate,lastmodifieddate',
    });
    if (ctx.cursor) {
      params.set('after', ctx.cursor);
    }
    const res = await ctx.fetch(
      `https://api.hubapi.com/crm/v3/objects/contacts?${params.toString()}`,
      { headers: { Authorization: `Bearer ${ctx.connection.access_token}` } },
    );
    const body = await res.json<{
      results: unknown[];
      paging?: { next?: { after: string } };
    }>();
    const items = body.results ?? [];
    const nextCursor = body.paging?.next?.after ?? null;
    return { items, nextCursor };
  },
});

/**
 * Polling trigger — new deals via CRM API v3.
 */
export const newDeal = defineTrigger<z.ZodUnknown, HubSpotConnection>({
  key: 'new_deal',
  displayName: 'New Deal (Polling)',
  type: 'polling',
  sampleSchema: z.unknown(),
  dedupeKey: (d) => (d as { id?: string }).id ?? JSON.stringify(d),
  poll: async (
    ctx: PollContext<HubSpotConnection>,
  ): Promise<PollResult<unknown>> => {
    const params = new URLSearchParams({
      limit: '50',
      sort: 'createdate',
      properties: 'dealname,amount,dealstage,pipeline,createdate,closedate',
    });
    if (ctx.cursor) params.set('after', ctx.cursor);
    const res = await ctx.fetch(
      `https://api.hubapi.com/crm/v3/objects/deals?${params.toString()}`,
      { headers: { Authorization: `Bearer ${ctx.connection.access_token}` } },
    );
    const body = await res.json<{
      results: unknown[];
      paging?: { next?: { after: string } };
    }>();
    return { items: body.results ?? [], nextCursor: body.paging?.next?.after ?? null };
  },
});
