import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';

type SheetsConnection = { access_token: string };

export const newSheetRow = defineTrigger<z.ZodUnknown, SheetsConnection>({
  key: 'new_sheet_row',
  displayName: 'New Row in Sheet (Polling)',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  type: 'polling',
  sampleSchema: z.unknown(),
  dedupeKey: (r) => String((r as { rowIndex?: number }).rowIndex ?? JSON.stringify(r)),
  poll: async (ctx: PollContext<SheetsConnection>): Promise<PollResult<unknown>> => {
    const conn = ctx.connection as SheetsConnection & { spreadsheetId?: string; sheetRange?: string };
    const spreadsheetId = conn.spreadsheetId;
    const range = conn.sheetRange ?? 'Sheet1';
    if (!spreadsheetId) return { items: [], nextCursor: ctx.cursor };

    const lastSeenRow = ctx.cursor ? parseInt(ctx.cursor, 10) : 0;
    const params = new URLSearchParams({ majorDimension: 'ROWS', valueRenderOption: 'UNFORMATTED_VALUE' });
    const res = await ctx.fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?${params}`,
      { headers: { Authorization: `Bearer ${ctx.connection.access_token}` } },
    );
    const body = await res.json<{ values?: (string | number | boolean | null)[][] }>();
    const allRows = body.values ?? [];
    const newRows = allRows.slice(lastSeenRow);
    // Return as keyed objects so the variable picker can show row.rowIndex, row.values.0, etc.
    const items = newRows.map((values, i) => ({
      rowIndex: lastSeenRow + i,
      values: Object.fromEntries(values.map((v, col) => [String(col), v ?? null])),
    }));
    const nextCursor = allRows.length > 0 ? String(allRows.length) : ctx.cursor;
    return { items, nextCursor: nextCursor ?? null };
  },
});
