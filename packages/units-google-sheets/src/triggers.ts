import { z } from 'zod';
import { defineTrigger, getAccessToken } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';
import { loadSheetTabs, loadSpreadsheets } from './units.js';

const SHEETS = 'https://sheets.googleapis.com/v4';

interface SheetsConnection {
  accessToken: string;
}
type Cell = string | number | boolean | null;

/**
 * Polling trigger — emits once per new row appended to a sheet.
 *
 * The spreadsheet/tab to watch come from the node's configured inputs
 * (`ctx.nodeInputs`), picked from cascading dropdowns — NOT from the connection
 * (the previous version read `ctx.connection.spreadsheetId`, which never exists,
 * so it could never fire). With `hasHeaderRow`, the header row names the emitted
 * `fields`. On first activation we record the current row count without emitting
 * (no backfill flood). Dedupe is by 1-based sheet row number, which is stable for
 * the append-only sheets this trigger targets.
 */
export const newSheetRow = defineTrigger<z.ZodUnknown, SheetsConnection>({
  key: 'new_sheet_row',
  displayName: 'New Spreadsheet Row',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  type: 'polling',
  inputs: z.object({
    spreadsheetId: z
      .string()
      .meta({ title: 'Spreadsheet', description: 'The spreadsheet to watch.' }),
    sheetName: z
      .string()
      .meta({ title: 'Worksheet', description: 'The tab to watch for new rows.' }),
    hasHeaderRow: z
      .boolean()
      .default(true)
      .meta({
        title: 'First row is a header',
        description: 'Use the first row to name each column.',
      }),
  }),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  sampleSchema: z.unknown(),
  dedupeKey: (r) => String((r as { rowNumber?: number }).rowNumber ?? JSON.stringify(r)),
  poll: async (ctx: PollContext<SheetsConnection>): Promise<PollResult<unknown>> => {
    const spreadsheetId = ctx.nodeInputs.spreadsheetId;
    const sheetName =
      typeof ctx.nodeInputs.sheetName === 'string' ? ctx.nodeInputs.sheetName : 'Sheet1';
    const hasHeaderRow = ctx.nodeInputs.hasHeaderRow !== false;
    if (typeof spreadsheetId !== 'string' || !spreadsheetId)
      return { items: [], nextCursor: ctx.cursor };

    const params = new URLSearchParams({
      majorDimension: 'ROWS',
      valueRenderOption: 'UNFORMATTED_VALUE',
    });
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}?${params.toString()}`,
      { headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` } },
    );
    // A poller fetch failing shouldn't crash the worker; skip this tick.
    if (res.status < 200 || res.status >= 300) return { items: [], nextCursor: ctx.cursor };
    const body = await res.json<{ values?: Cell[][] }>();
    const allRows = body.values ?? [];

    const headerRow = hasHeaderRow ? (allRows[0] ?? []) : [];
    const dataStart = hasHeaderRow ? 1 : 0;
    const totalDataRows = Math.max(allRows.length - dataStart, 0);

    // First activation: record the count, don't backfill existing rows.
    if (ctx.cursor === null) return { items: [], nextCursor: String(totalDataRows) };

    const lastSeen = Number.parseInt(ctx.cursor, 10) || 0;
    if (totalDataRows <= lastSeen) return { items: [], nextCursor: String(totalDataRows) };

    const items: unknown[] = [];
    for (let i = lastSeen; i < totalDataRows; i++) {
      const values = allRows[dataStart + i] ?? [];
      const rowNumber = dataStart + i + 1; // 1-based sheet row
      const fields: Record<string, Cell> = {};
      if (hasHeaderRow) {
        headerRow.forEach((h, c) => {
          fields[String(h ?? `Column ${c + 1}`)] = values[c] ?? null;
        });
      } else {
        values.forEach((v, c) => {
          fields[`column_${c + 1}`] = v ?? null;
        });
      }
      items.push({ rowNumber, fields, values });
    }
    return { items, nextCursor: String(totalDataRows) };
  },
});
