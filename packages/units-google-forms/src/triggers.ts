import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';

const FORMS_BASE = 'https://forms.googleapis.com/v1';

type FormsConnection = { accessToken: string };

/**
 * Polling trigger — emits once per new Google Form submission.
 * Cursor = ISO8601 timestamp of the most recently seen `lastSubmittedTime`.
 * The `formId` must be stored on the connection metadata as `conn.formId`.
 */
export const newFormResponse = defineTrigger<z.ZodUnknown, FormsConnection>({
  key: 'new_form_response',
  displayName: 'New Form Response (Polling)',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  type: 'polling',
  sampleSchema: z.unknown(),
  dedupeKey: (r) => (r as { responseId?: string }).responseId ?? JSON.stringify(r),
  poll: async (ctx: PollContext<FormsConnection>): Promise<PollResult<unknown>> => {
    const conn = ctx.connection as FormsConnection & { formId?: string };
    const formId = conn.formId;
    if (!formId) return { items: [], nextCursor: ctx.cursor };

    const params = new URLSearchParams({ pageSize: '50' });
    if (ctx.cursor) params.set('filter', `timestamp > ${ctx.cursor}`);

    const res = await ctx.fetch(
      `${FORMS_BASE}/forms/${encodeURIComponent(formId)}/responses?${params}`,
      { headers: { Authorization: `Bearer ${ctx.connection.accessToken}` } },
    );
    const body = await res.json<{ responses?: unknown[] }>();
    const items = body.responses ?? [];
    let nextCursor = ctx.cursor ?? null;
    for (const r of items) {
      const t = (r as { lastSubmittedTime?: string }).lastSubmittedTime ?? '';
      if (!nextCursor || t > nextCursor) nextCursor = t;
    }
    return { items, nextCursor };
  },
});
