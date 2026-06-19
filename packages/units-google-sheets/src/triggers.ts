import { z } from 'zod';
import { defineTrigger, getAccessToken } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';
import { loadSheetTabs, loadSpreadsheets } from './units.js';

const SHEETS = 'https://sheets.googleapis.com/v4';
const DRIVE = 'https://www.googleapis.com/drive/v3';

interface SheetsConnection {
  accessToken: string;
}
type Cell = string | number | boolean | null;

/** djb2 string hash → short hex; used to detect row-content changes. */
function hashContent(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16);
}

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
    hasHeaderRow: z.boolean().default(true).meta({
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

// ─── New Spreadsheet (Drive file created) ────────────────────────────────────
//
// Polls Drive for spreadsheet files ordered by createdTime desc. Cursor is the
// most-recent createdTime seen (RFC-3339, lexically comparable); dedupe on file
// id. First poll baselines and emits nothing (no backfill flood).

interface DriveFile {
  id?: string;
  name?: string;
  createdTime?: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export const newSpreadsheet = defineTrigger<z.ZodUnknown, SheetsConnection>({
  key: 'new_spreadsheet',
  displayName: 'New Spreadsheet',
  description: 'Triggers when a new Google Sheets spreadsheet file is created.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  type: 'polling',
  inputs: z.object({}),
  sampleSchema: z.unknown(),
  dedupeKey: (r) => (r as { id?: string }).id ?? JSON.stringify(r),
  poll: async (ctx: PollContext<SheetsConnection>): Promise<PollResult<unknown>> => {
    const params = new URLSearchParams({
      q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
      orderBy: 'createdTime desc',
      fields: 'files(id,name,createdTime,modifiedTime,webViewLink)',
      pageSize: '100',
      // Surface spreadsheets created on Shared (Team) Drives, not just My Drive.
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    const res = await ctx.fetch(`${DRIVE}/files?${params.toString()}`, {
      headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` },
    });
    // A poller fetch failing shouldn't crash the worker; skip this tick.
    if (res.status < 200 || res.status >= 300) return { items: [], nextCursor: ctx.cursor };
    const body = await res.json<{ files?: DriveFile[] }>();
    const files = body.files ?? [];
    const maxCreated = files.reduce(
      (m, f) => (f.createdTime && f.createdTime > m ? f.createdTime : m),
      '',
    );

    if (ctx.cursor === null) return { items: [], nextCursor: maxCreated };
    const fresh = files
      .filter((f) => (f.createdTime ?? '') > ctx.cursor!)
      .sort((a, b) => (a.createdTime ?? '').localeCompare(b.createdTime ?? ''));
    return { items: fresh, nextCursor: maxCreated > ctx.cursor ? maxCreated : ctx.cursor };
  },
});

// ─── New or Updated Spreadsheet Row ──────────────────────────────────────────
//
// Like `new_sheet_row` but re-fires a row when its content changes. Sheets has no
// per-row timestamp, so we detect change by CONTENT: the cursor stores the set of
// row content-hashes seen on the last poll, and a row fires when its hash isn't in
// that set (a brand-new row, or an edit that produced a new hash). Keying on
// content rather than row position means deleting a row (which shifts every row
// below up) no longer spuriously re-fires those rows, and the cursor stays bounded
// to the current row count (it's the current hashes, not an ever-growing union).
// dedupeKey is the content-hash so the platform's dedupe layer is the final guard.
// Caveat: two byte-identical rows collapse to one emission.

function serializeRowHashes(hashes: Set<string>): string {
  return JSON.stringify([...hashes]);
}
function parseRowHashes(cursor: string | null): Set<string> | null {
  if (cursor === null) return null;
  try {
    const parsed = JSON.parse(cursor) as unknown;
    // Arrays are the current format; legacy object cursors fall through to a
    // one-time re-baseline (returns null) — safe, just suppresses one poll.
    if (Array.isArray(parsed)) return new Set(parsed as string[]);
  } catch {
    /* legacy/empty cursor — treat as baseline */
  }
  return null;
}

export const newOrUpdatedSheetRow = defineTrigger<z.ZodUnknown, SheetsConnection>({
  key: 'new_or_updated_sheet_row',
  displayName: 'New or Updated Spreadsheet Row',
  description: 'Triggers when a row is added to a sheet or an existing row is modified.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  type: 'polling',
  inputs: z.object({
    spreadsheetId: z
      .string()
      .meta({ title: 'Spreadsheet', description: 'The spreadsheet to watch.' }),
    sheetName: z
      .string()
      .meta({ title: 'Worksheet', description: 'The tab to watch for added or changed rows.' }),
    hasHeaderRow: z.boolean().default(true).meta({
      title: 'First row is a header',
      description: 'Use the first row to name each column.',
    }),
  }),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  sampleSchema: z.unknown(),
  dedupeKey: (r) => {
    const row = r as { contentHash?: string };
    return row.contentHash ?? JSON.stringify(r);
  },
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
    if (res.status < 200 || res.status >= 300) return { items: [], nextCursor: ctx.cursor };
    const body = await res.json<{ values?: Cell[][] }>();
    const allRows = body.values ?? [];

    const headerRow = hasHeaderRow ? (allRows[0] ?? []) : [];
    const dataStart = hasHeaderRow ? 1 : 0;

    // Compute the content hash of every data row (the set is the new cursor).
    const current = new Set<string>();
    const built: { contentHash: string; payload: unknown }[] = [];
    for (let i = dataStart; i < allRows.length; i++) {
      const values = allRows[i] ?? [];
      const rowNumber = i + 1; // 1-based sheet row
      const contentHash = hashContent(JSON.stringify(values));
      current.add(contentHash);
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
      built.push({ contentHash, payload: { rowNumber, contentHash, fields, values } });
    }

    const prev = parseRowHashes(ctx.cursor);
    // First activation: baseline the hashes, don't backfill.
    if (prev === null) return { items: [], nextCursor: serializeRowHashes(current) };

    // Emit rows whose content is new since last poll (added or edited).
    const items = built.filter((b) => !prev.has(b.contentHash)).map((b) => b.payload);
    return { items, nextCursor: serializeRowHashes(current) };
  },
});

// ─── New Worksheet (tab added to a spreadsheet) ──────────────────────────────
//
// Polls the spreadsheet's sheet list. sheetIds are assigned and only grow, so we
// watermark on the max sheetId seen; first poll baselines and emits nothing.
// Dedupe on sheetId.

interface SheetProps {
  sheetId: number;
  title: string;
  index: number;
}

export const newWorksheet = defineTrigger<z.ZodUnknown, SheetsConnection>({
  key: 'new_worksheet',
  displayName: 'New Worksheet',
  description: 'Triggers when a new worksheet (tab) is added to the chosen spreadsheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  type: 'polling',
  inputs: z.object({
    spreadsheetId: z
      .string()
      .meta({ title: 'Spreadsheet', description: 'The spreadsheet to watch for new tabs.' }),
  }),
  loadOptions: { spreadsheetId: loadSpreadsheets },
  sampleSchema: z.unknown(),
  dedupeKey: (r) => String((r as { sheetId?: number }).sheetId ?? JSON.stringify(r)),
  poll: async (ctx: PollContext<SheetsConnection>): Promise<PollResult<unknown>> => {
    const spreadsheetId = ctx.nodeInputs.spreadsheetId;
    if (typeof spreadsheetId !== 'string' || !spreadsheetId)
      return { items: [], nextCursor: ctx.cursor };

    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties`,
      { headers: { Authorization: `Bearer ${getAccessToken(ctx.connection)}` } },
    );
    if (res.status < 200 || res.status >= 300) return { items: [], nextCursor: ctx.cursor };
    const body = await res.json<{ sheets?: { properties: SheetProps }[] }>();
    const sheets = (body.sheets ?? []).map((s) => s.properties);
    const maxId = sheets.reduce((m, s) => Math.max(m, s.sheetId), 0);

    if (ctx.cursor === null) return { items: [], nextCursor: String(maxId) };
    const lastSeen = Number.parseInt(ctx.cursor, 10) || 0;
    const fresh = sheets
      .filter((s) => s.sheetId > lastSeen)
      .sort((a, b) => a.sheetId - b.sheetId)
      .map((s) => ({ sheetId: s.sheetId, title: s.title, index: s.index, spreadsheetId }));
    return { items: fresh, nextCursor: String(Math.max(lastSeen, maxId)) };
  },
});

export const googleSheetsTriggers = [
  newSheetRow,
  newSpreadsheet,
  newOrUpdatedSheetRow,
  newWorksheet,
] as const;
