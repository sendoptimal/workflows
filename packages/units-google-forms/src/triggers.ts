import { z } from 'zod';
import { defineTrigger, getAccessToken } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';
import { FORMS, fetchQuestionTitles, loadForms, mapResponse } from './client.js';

interface FormsConnection {
  accessToken: string;
}

interface RawResponse {
  responseId?: string;
  lastSubmittedTime?: string;
}

/**
 * Polling trigger — emits once per new (or edited) Google Form submission.
 *
 * The form to watch comes from the node's configured inputs (`ctx.nodeInputs`),
 * picked from a dropdown — NOT from the connection. Responses are emitted with a
 * `fields` object keyed by question title (see mapResponse). Cursor = the latest
 * `lastSubmittedTime` seen; the Forms API only supports `timestamp >` filtering,
 * and an edited response bumps that time, so edits re-fire (hence "or Updated").
 */
export const newFormResponse = defineTrigger<z.ZodUnknown, FormsConnection>({
  key: 'new_form_response',
  displayName: 'New or Updated Form Response',
  description: 'Triggers when a form receives a new response (or an existing response is edited).',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  type: 'polling',
  inputs: z.object({
    formId: z
      .string()
      .meta({ title: 'Form', description: 'The Google Form to watch for responses.' }),
  }),
  loadOptions: { formId: loadForms },
  sampleSchema: z.unknown(),
  dedupeKey: (r) => (r as { responseId?: string }).responseId ?? JSON.stringify(r),
  poll: async (ctx: PollContext<FormsConnection>): Promise<PollResult<unknown>> => {
    const formId = ctx.nodeInputs.formId;
    if (typeof formId !== 'string' || !formId) return { items: [], nextCursor: ctx.cursor };

    const titles = await fetchQuestionTitles(ctx.fetch, ctx.connection, formId);

    // Page through all responses matching the cursor filter so a burst within one
    // interval isn't truncated at pageSize.
    const raw: RawResponse[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ pageSize: '100' });
      if (ctx.cursor) params.set('filter', `timestamp > ${ctx.cursor}`);
      if (pageToken) params.set('pageToken', pageToken);
      const res = await ctx.fetch(
        `${FORMS}/forms/${encodeURIComponent(formId)}/responses?${params.toString()}`,
        { headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` } },
      );
      // A poller fetch failing shouldn't crash the worker; bail this tick.
      if (res.status < 200 || res.status >= 300) break;
      const body = await res.json<{ responses?: RawResponse[]; nextPageToken?: string }>();
      raw.push(...(body.responses ?? []));
      pageToken = body.nextPageToken;
    } while (pageToken);

    let nextCursor = ctx.cursor ?? null;
    for (const r of raw) {
      const t = r.lastSubmittedTime ?? '';
      if (!nextCursor || t > nextCursor) nextCursor = t;
    }
    const items = raw.map((r) => mapResponse(r, titles));
    return { items, nextCursor };
  },
});
