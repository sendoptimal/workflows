import { z } from 'zod';
import { assertOk, defineUnit, getAccessToken } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem } from '@ncb/sdk';

const SHEETS = 'https://sheets.googleapis.com/v4';
const DRIVE = 'https://www.googleapis.com/drive/v3';

// ─── Auth ─────────────────────────────────────────────────────────────────────

function tok(ctx: { connection: unknown }): string {
  return getAccessToken(ctx.connection);
}
function auth(ctx: { connection: unknown }): Record<string, string> {
  return { Authorization: `Bearer ${tok(ctx)}` };
}
function jsonH(ctx: { connection: unknown }): Record<string, string> {
  return { ...auth(ctx), 'Content-Type': 'application/json' };
}

/** Stringify a cell value for comparison without "[object Object]" surprises. */
function cellStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  return JSON.stringify(v);
}

// ─── Runtime helper: numeric sheetId ─────────────────────────────────────────

async function resolveSheetId(
  fetch: (url: string, init?: RequestInit) => Promise<Response>,
  headers: Record<string, string>,
  spreadsheetId: string,
  sheetTitle: string,
): Promise<number | null> {
  const res = await fetch(
    `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties`,
    { headers },
  );
  const body = (await res.json()) as {
    sheets?: { properties: { title: string; sheetId: number } }[];
  };
  return body.sheets?.find((s) => s.properties.title === sheetTitle)?.properties.sheetId ?? null;
}

async function batchUpdate(
  fetch: (url: string, init?: RequestInit) => Promise<Response>,
  headers: Record<string, string>,
  spreadsheetId: string,
  requests: unknown[],
): Promise<unknown> {
  const res = await fetch(
    `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ requests }),
    },
  );
  return res.json();
}

// ─── loadOptions ──────────────────────────────────────────────────────────────

export async function loadSpreadsheets(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const params = new URLSearchParams({
    q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
    fields: 'files(id,name)',
    pageSize: '100',
    orderBy: 'modifiedTime desc',
    // Include spreadsheets that live on Shared (Team) Drives, not just My Drive.
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const res = await ctx.fetch(`${DRIVE}/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${tok(ctx)}` },
  });
  if (res.status === 403 || res.status === 401) {
    throw new Error(
      'Google Drive access is required to list spreadsheets. ' +
        'Please disconnect and reconnect your Google Sheets account to grant the new permission.',
    );
  }
  if (res.status < 200 || res.status >= 300) {
    const text = await res.text();
    throw new Error(`Google Drive API error (${String(res.status)}): ${text.slice(0, 200)}`);
  }
  const body = await res.json<{ files?: { id: string; name: string }[] }>();
  return (body.files ?? []).map((f) => ({ label: f.name, value: f.id }));
}

/** Wraps a loadOptions fetch — converts 401 into a clear reconnect message. */
async function sheetsApiFetch<T>(ctx: LoadOptionsContext, url: string): Promise<T> {
  let res;
  try {
    res = await ctx.fetch(url, { headers: { Authorization: `Bearer ${tok(ctx)}` } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('401') || msg.toLowerCase().includes('unauthorized')) {
      throw new Error(
        'Google token expired or missing the required scope. ' +
          'Please disconnect and reconnect your Google Sheets account.',
        { cause: err },
      );
    }
    throw err;
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      'Google token expired or missing the required scope. ' +
        'Please disconnect and reconnect your Google Sheets account.',
    );
  }
  if (res.status < 200 || res.status >= 300) {
    const text = await res.text();
    throw new Error(`Google Sheets API error (${String(res.status)}): ${text.slice(0, 200)}`);
  }
  return res.json<T>();
}

/** Sheet tab names as string — for range-based APIs. */
export async function loadSheetTabs(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const sid = ctx.dependsOn.spreadsheetId as string | undefined;
  if (!sid) return [];
  const body = await sheetsApiFetch<{
    sheets?: { properties: { title: string; index: number } }[];
  }>(ctx, `${SHEETS}/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties`);
  return (body.sheets ?? [])
    .sort((a, b) => a.properties.index - b.properties.index)
    .map((s) => ({ label: s.properties.title, value: s.properties.title }));
}

/** Sheet tab names with numeric sheetId as value — for batchUpdate APIs. */
async function loadSheetTabsById(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const sid = ctx.dependsOn.spreadsheetId as string | undefined;
  if (!sid) return [];
  const body = await sheetsApiFetch<{
    sheets?: { properties: { title: string; sheetId: number; index: number } }[];
  }>(ctx, `${SHEETS}/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties`);
  return (body.sheets ?? [])
    .sort((a, b) => a.properties.index - b.properties.index)
    .map((s) => ({ label: s.properties.title, value: s.properties.sheetId }));
}

/** Column headers from the selected sheet — for lookup/sort column pickers. */
async function loadColumnHeaders(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const sid = ctx.dependsOn.spreadsheetId as string | undefined;
  const sheet = ctx.dependsOn.sheetName as string | undefined;
  if (!sid || !sheet) return [];
  const body = await sheetsApiFetch<{ values?: string[][] }>(
    ctx,
    `${SHEETS}/spreadsheets/${encodeURIComponent(sid)}/values/${encodeURIComponent(`${sheet}!1:1`)}?valueRenderOption=FORMATTED_VALUE`,
  );
  const headers = body.values?.[0] ?? [];
  return headers.map((h, i) => ({ label: h || `Column ${String.fromCharCode(65 + i)}`, value: h }));
}

// ═══════════════════════════════════════════════════════════════════════════════
// READ
// ═══════════════════════════════════════════════════════════════════════════════

export const sheetsGetValues = defineUnit({
  key: 'sheets_get_values',
  displayName: 'Get Data Range',
  description: 'Read cell values from a specific range in a Google Sheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z
      .string()
      .meta({ title: 'Spreadsheet', description: 'Select your Google Sheet' }),
    range: z.string().meta({
      title: 'Sheet / Range',
      description: 'Select a sheet tab, or type a range like Sheet1!A1:D10',
    }),
    majorDimension: z
      .enum(['ROWS', 'COLUMNS'])
      .default('ROWS')
      .optional()
      .meta({ title: 'Dimension', description: 'Return data as rows (default) or columns' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, range: loadSheetTabs },
  run: async (ctx) => {
    const {
      spreadsheetId,
      range,
      majorDimension = 'ROWS',
    } = ctx.inputs as {
      spreadsheetId: string;
      range: string;
      majorDimension?: string;
    };
    const params = new URLSearchParams({ majorDimension, valueRenderOption: 'UNFORMATTED_VALUE' });
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?${params.toString()}`,
      { headers: auth(ctx) },
    );
    const body = await res.json<{ values?: unknown[][]; range?: string }>();
    const values = body.values ?? [];
    return {
      values,
      rowCount: values.length,
      columnCount: values.reduce((m, r) => Math.max(m, r.length), 0),
      range: body.range,
    };
  },
});

export const sheetsGetSpreadsheet = defineUnit({
  key: 'sheets_get_spreadsheet',
  displayName: 'Get Spreadsheet by ID',
  description: 'Get spreadsheet metadata including all sheet tabs and their properties.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets },
  run: async (ctx) => {
    const { spreadsheetId } = ctx.inputs;
    const res = await ctx.fetch(`${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}`, {
      headers: auth(ctx),
    });
    return res.json();
  },
});

export const sheetsGetRowById = defineUnit({
  key: 'sheets_get_row_by_id',
  displayName: 'Get Row by ID',
  description: 'Fetch a specific row by its row number. Row 1 is typically the header.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    rowNumber: z
      .number()
      .int()
      .min(1)
      .meta({ title: 'Row Number', description: '1 = header row, 2 = first data row' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, rowNumber } = ctx.inputs;
    const range = `${sheetName}!${rowNumber}:${rowNumber}`;
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`,
      { headers: auth(ctx) },
    );
    const body = await res.json<{ values?: unknown[][] }>();
    const values = body.values?.[0] ?? [];
    return { rowNumber, values, found: values.length > 0 };
  },
});

export const sheetsGetManyRows = defineUnit({
  key: 'sheets_get_many_rows',
  displayName: 'Get Many Spreadsheet Rows',
  description: 'Return up to 1,500 rows. Column headers become object keys when enabled.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    hasHeaderRow: z.boolean().default(true).meta({
      title: 'First Row is Header',
      description: 'Use column headers as field names in the output',
    }),
    maxRows: z
      .number()
      .int()
      .min(1)
      .max(1500)
      .default(500)
      .meta({ title: 'Max Rows', description: 'Maximum number of rows to return (up to 1,500)' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, hasHeaderRow, maxRows } = ctx.inputs;
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}?valueRenderOption=UNFORMATTED_VALUE`,
      { headers: auth(ctx) },
    );
    const body = await res.json<{ values?: unknown[][] }>();
    const all = body.values ?? [];
    const headers = hasHeaderRow ? ((all[0] as string[]) ?? []) : null;
    const dataRows = hasHeaderRow ? all.slice(1) : all;
    const rows = dataRows.slice(0, maxRows).map((row, i) => {
      if (!headers) return { rowNumber: i + 1, values: row };
      const obj: Record<string, unknown> = { rowNumber: i + 2 };
      headers.forEach((h, j) => {
        obj[h || `col_${j}`] = row[j] ?? null;
      });
      return obj;
    });
    return { rows, totalRows: dataRows.length, returnedRows: rows.length };
  },
});

export const sheetsLookupRow = defineUnit({
  key: 'sheets_lookup_row',
  displayName: 'Lookup Spreadsheet Row',
  description: 'Find the first row where a column matches a value.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    lookupColumn: z
      .string()
      .meta({ title: 'Lookup Column', description: 'Select a column header to search in' }),
    lookupValue: z.string().meta({ title: 'Lookup Value', description: 'The value to search for' }),
  }),
  outputs: z.unknown(),
  loadOptions: {
    spreadsheetId: loadSpreadsheets,
    sheetName: loadSheetTabs,
    lookupColumn: loadColumnHeaders,
  },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, lookupColumn, lookupValue } = ctx.inputs;
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}?valueRenderOption=UNFORMATTED_VALUE`,
      { headers: auth(ctx) },
    );
    const body = await res.json<{ values?: unknown[][] }>();
    const all = body.values ?? [];
    if (all.length === 0) return { found: false, row: null, rowNumber: null };
    const headers = all[0] as string[];
    const colIdx = headers.indexOf(lookupColumn);
    if (colIdx === -1) return { found: false, row: null, rowNumber: null };
    for (let i = 1; i < all.length; i++) {
      const row = all[i]!;
      if (cellStr(row[colIdx]) === lookupValue) {
        const obj: Record<string, unknown> = { rowNumber: i + 1 };
        headers.forEach((h, j) => {
          obj[h || `col_${j}`] = row[j] ?? null;
        });
        return { found: true, row: obj, rowNumber: i + 1 };
      }
    }
    return { found: false, row: null, rowNumber: null };
  },
});

export const sheetsLookupRows = defineUnit({
  key: 'sheets_lookup_rows',
  displayName: 'Lookup Spreadsheet Rows (Advanced)',
  description: 'Find up to 500 rows matching a column and value.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    lookupColumn: z
      .string()
      .meta({ title: 'Lookup Column', description: 'Column header to search in' }),
    lookupValue: z.string().meta({ title: 'Lookup Value', description: 'Value to search for' }),
    maxRows: z
      .number()
      .int()
      .min(1)
      .max(500)
      .default(100)
      .meta({ title: 'Max Rows', description: 'Maximum matching rows to return' }),
  }),
  outputs: z.unknown(),
  loadOptions: {
    spreadsheetId: loadSpreadsheets,
    sheetName: loadSheetTabs,
    lookupColumn: loadColumnHeaders,
  },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, lookupColumn, lookupValue, maxRows } = ctx.inputs;
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}?valueRenderOption=UNFORMATTED_VALUE`,
      { headers: auth(ctx) },
    );
    const body = await res.json<{ values?: unknown[][] }>();
    const all = body.values ?? [];
    if (all.length === 0) return { rows: [], totalMatches: 0 };
    const headers = all[0] as string[];
    const colIdx = headers.indexOf(lookupColumn);
    const matched: unknown[] = [];
    for (let i = 1; i < all.length && matched.length < maxRows; i++) {
      const row = all[i]!;
      if (cellStr(row[colIdx]) === lookupValue) {
        const obj: Record<string, unknown> = { rowNumber: i + 1 };
        headers.forEach((h, j) => {
          obj[h || `col_${j}`] = row[j] ?? null;
        });
        matched.push(obj);
      }
    }
    return { rows: matched, totalMatches: matched.length };
  },
});

export const sheetsFindWorksheet = defineUnit({
  key: 'sheets_find_worksheet',
  displayName: 'Find Worksheet',
  description: 'Find a worksheet tab by its title.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetTitle: z
      .string()
      .meta({ title: 'Sheet Title', description: 'Exact title of the sheet tab to find' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets },
  run: async (ctx) => {
    const { spreadsheetId, sheetTitle } = ctx.inputs;
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties`,
      { headers: auth(ctx) },
    );
    const body = await res.json<{
      sheets?: { properties: { title: string; sheetId: number; index: number } }[];
    }>();
    const sheet = body.sheets?.find((s) => s.properties.title === sheetTitle);
    return { found: !!sheet, sheet: sheet?.properties ?? null };
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// ROW WRITE
// ═══════════════════════════════════════════════════════════════════════════════

export const sheetsCreateRow = defineUnit({
  key: 'sheets_create_row',
  displayName: 'Create Spreadsheet Row',
  description: 'Append a new row at the bottom of a sheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    values: z
      .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .meta({ title: 'Row Values', description: 'Values for each cell, left to right' }),
  }),
  outputs: z.unknown(),
  loadOptions: {
    spreadsheetId: loadSpreadsheets,
    sheetName: loadSheetTabs,
    columnHeaders: loadColumnHeaders,
  },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, values } = ctx.inputs as {
      spreadsheetId: string;
      sheetName: string;
      values: unknown[];
    };
    const params = new URLSearchParams({
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
    });
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}:append?${params.toString()}`,
      { method: 'POST', headers: jsonH(ctx), body: JSON.stringify({ values: [values] }) },
    );
    return res.json();
  },
});

export const sheetsCreateRowAtTop = defineUnit({
  key: 'sheets_create_row_at_top',
  displayName: 'Create Spreadsheet Row at Top',
  description: 'Insert a new row immediately after the header row (position 2).',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    values: z
      .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .meta({ title: 'Row Values', description: 'Values for each cell, left to right' }),
  }),
  outputs: z.unknown(),
  loadOptions: {
    spreadsheetId: loadSpreadsheets,
    sheetName: loadSheetTabs,
    columnHeaders: loadColumnHeaders,
  },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, values } = ctx.inputs as {
      spreadsheetId: string;
      sheetName: string;
      values: unknown[];
    };
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    await batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        insertDimension: {
          range: { sheetId, dimension: 'ROWS', startIndex: 1, endIndex: 2 },
          inheritFromBefore: false,
        },
      },
    ]);
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${sheetName}!A2`)}?valueInputOption=USER_ENTERED`,
      { method: 'PUT', headers: jsonH(ctx), body: JSON.stringify({ values: [values] }) },
    );
    return res.json();
  },
});

export const sheetsCreateMultipleRows = defineUnit({
  key: 'sheets_create_multiple_rows',
  displayName: 'Create Multiple Spreadsheet Rows',
  description: 'Append multiple rows at once to a sheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    rows: z
      .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
      .min(1)
      .meta({ title: 'Rows', description: 'Array of rows — each row is an array of cell values' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, rows } = ctx.inputs as {
      spreadsheetId: string;
      sheetName: string;
      rows: unknown[][];
    };
    const params = new URLSearchParams({
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
    });
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}:append?${params.toString()}`,
      { method: 'POST', headers: jsonH(ctx), body: JSON.stringify({ values: rows }) },
    );
    return res.json();
  },
});

export const sheetsUpdateRow = defineUnit({
  key: 'sheets_update_row',
  displayName: 'Update Spreadsheet Row',
  description: 'Overwrite all cells in a specific row number.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    rowNumber: z.number().int().min(1).meta({
      title: 'Row Number',
      description: 'Which row to update (1 = header, 2 = first data row)',
    }),
    values: z
      .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .meta({ title: 'Row Values', description: 'New cell values left to right' }),
  }),
  outputs: z.unknown(),
  loadOptions: {
    spreadsheetId: loadSpreadsheets,
    sheetName: loadSheetTabs,
    columnHeaders: loadColumnHeaders,
  },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, rowNumber, values } = ctx.inputs as {
      spreadsheetId: string;
      sheetName: string;
      rowNumber: number;
      values: unknown[];
    };
    const range = `${sheetName}!${rowNumber}:${rowNumber}`;
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      { method: 'PUT', headers: jsonH(ctx), body: JSON.stringify({ values: [values] }) },
    );
    return res.json();
  },
});

export const sheetsDeleteRows = defineUnit({
  key: 'sheets_delete_rows',
  displayName: 'Delete Spreadsheet Row(s)',
  description: 'Permanently delete one or more rows. The rows below shift up.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    startRowNumber: z
      .number()
      .int()
      .min(1)
      .meta({ title: 'Start Row', description: 'First row to delete (1-based)' }),
    endRowNumber: z.number().int().min(1).meta({
      title: 'End Row',
      description: 'Last row to delete (inclusive). Same as Start Row to delete one row.',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, startRowNumber, endRowNumber } = ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        deleteDimension: {
          range: {
            sheetId,
            dimension: 'ROWS',
            startIndex: startRowNumber - 1,
            endIndex: endRowNumber,
          },
        },
      },
    ]);
  },
});

export const sheetsClearRows = defineUnit({
  key: 'sheets_clear_rows',
  displayName: 'Clear Spreadsheet Row(s)',
  description: 'Erase cell contents in one or more rows while keeping the row structure intact.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    startRowNumber: z
      .number()
      .int()
      .min(1)
      .meta({ title: 'Start Row', description: 'First row to clear (1-based)' }),
    endRowNumber: z
      .number()
      .int()
      .min(1)
      .meta({ title: 'End Row', description: 'Last row to clear (inclusive)' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, startRowNumber, endRowNumber } = ctx.inputs;
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({ ranges: [`${sheetName}!${startRowNumber}:${endRowNumber}`] }),
      },
    );
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// SHEET / SPREADSHEET MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════════════

export const sheetsCreateSpreadsheet = defineUnit({
  key: 'sheets_create',
  displayName: 'Create Spreadsheet',
  description: 'Create a new blank Google Spreadsheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    title: z
      .string()
      .meta({ title: 'Spreadsheet Title', description: 'Name for the new spreadsheet' }),
    sheetTitle: z.string().optional().default('Sheet1').meta({
      title: 'First Sheet Name',
      description: 'Title of the first tab (defaults to Sheet1)',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { title, sheetTitle = 'Sheet1' } = ctx.inputs as { title: string; sheetTitle?: string };
    const res = await ctx.fetch(`${SHEETS}/spreadsheets`, {
      method: 'POST',
      headers: jsonH(ctx),
      body: JSON.stringify({
        properties: { title },
        sheets: [{ properties: { title: sheetTitle } }],
      }),
    });
    return res.json();
  },
});

export const sheetsCreateWorksheet = defineUnit({
  key: 'sheets_create_worksheet',
  displayName: 'Create Worksheet',
  description: 'Add a new sheet tab to an existing spreadsheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetTitle: z.string().meta({ title: 'New Sheet Name', description: 'Title for the new tab' }),
    index: z
      .number()
      .int()
      .min(0)
      .optional()
      .meta({ title: 'Position', description: '0-based position. Leave blank to add at the end.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets },
  run: async (ctx) => {
    const { spreadsheetId, sheetTitle, index } = ctx.inputs;
    const props: Record<string, unknown> = { title: sheetTitle };
    if (index !== undefined) props.index = index;
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      { addSheet: { properties: props } },
    ]);
  },
});

export const sheetsCopyWorksheet = defineUnit({
  key: 'sheets_copy_worksheet',
  displayName: 'Copy Worksheet',
  description: 'Duplicate a sheet tab into the same or a different spreadsheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Source Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet to Copy' }),
    destinationSpreadsheetId: z.string().optional().meta({
      title: 'Destination Spreadsheet',
      description: 'Leave blank to copy within the same spreadsheet',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, destinationSpreadsheetId } = ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    const destId = destinationSpreadsheetId ?? spreadsheetId;
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/sheets/${sheetId}:copyTo`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({ destinationSpreadsheetId: destId }),
      },
    );
    return res.json();
  },
});

export const sheetsDeleteSheet = defineUnit({
  key: 'sheets_delete_sheet',
  displayName: 'Delete Sheet',
  description: 'Permanently delete a worksheet tab. This cannot be undone.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet to Delete' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName } = ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      { deleteSheet: { sheetId } },
    ]);
  },
});

export const sheetsRenameSheet = defineUnit({
  key: 'sheets_rename_sheet',
  displayName: 'Rename Sheet',
  description: 'Rename an existing worksheet tab.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet to Rename' }),
    newTitle: z.string().meta({ title: 'New Name', description: 'New title for this sheet tab' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, newTitle } = ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        updateSheetProperties: { properties: { sheetId, title: newTitle }, fields: 'title' },
      },
    ]);
  },
});

export const sheetsChangeSheetProperties = defineUnit({
  key: 'sheets_change_sheet_properties',
  displayName: 'Change Sheet Properties',
  description: 'Update frozen rows/columns, tab position, or visibility of a sheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    frozenRowCount: z.number().int().min(0).optional().meta({
      title: 'Frozen Rows',
      description: 'Number of rows to freeze at the top (0 to unfreeze)',
    }),
    frozenColumnCount: z.number().int().min(0).optional().meta({
      title: 'Frozen Columns',
      description: 'Number of columns to freeze on the left (0 to unfreeze)',
    }),
    hidden: z
      .boolean()
      .optional()
      .meta({ title: 'Hidden', description: 'true = hide the tab, false = show it' }),
    index: z
      .number()
      .int()
      .min(0)
      .optional()
      .meta({ title: 'Tab Position', description: '0-based position among tabs' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, frozenRowCount, frozenColumnCount, hidden, index } =
      ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    const props: Record<string, unknown> = { sheetId };
    const fields: string[] = [];
    if (frozenRowCount !== undefined) {
      props.gridProperties = { ...(props.gridProperties ?? {}), frozenRowCount };
      fields.push('gridProperties.frozenRowCount');
    }
    if (frozenColumnCount !== undefined) {
      props.gridProperties = { ...(props.gridProperties ?? {}), frozenColumnCount };
      fields.push('gridProperties.frozenColumnCount');
    }
    if (hidden !== undefined) {
      props.hidden = hidden;
      fields.push('hidden');
    }
    if (index !== undefined) {
      props.index = index;
      fields.push('index');
    }
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        updateSheetProperties: { properties: props, fields: fields.join(',') },
      },
    ]);
  },
});

export const sheetsCreateColumn = defineUnit({
  key: 'sheets_create_column',
  displayName: 'Create Spreadsheet Column',
  description: 'Insert a new blank column into a sheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    columnIndex: z.number().int().min(0).meta({
      title: 'Insert Before Column',
      description: '0-based column index — 0 inserts before column A, 1 before column B, etc.',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, columnIndex } = ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        insertDimension: {
          range: {
            sheetId,
            dimension: 'COLUMNS',
            startIndex: columnIndex,
            endIndex: columnIndex + 1,
          },
          inheritFromBefore: false,
        },
      },
    ]);
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// RANGE / FORMATTING
// ═══════════════════════════════════════════════════════════════════════════════

export const sheetsAppendRows = defineUnit({
  key: 'sheets_append_rows',
  displayName: 'Update Spreadsheet Values',
  description: 'Write values into a specific range, overwriting existing data.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    range: z.string().meta({ title: 'Range', description: 'A1 notation range e.g. Sheet1!A2:C5' }),
    values: z
      .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
      .min(1)
      .meta({ title: 'Values', description: '2-D array of values matching the target range' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, range: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, range, values } = ctx.inputs as {
      spreadsheetId: string;
      range: string;
      values: unknown[][];
    };
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      { method: 'PUT', headers: jsonH(ctx), body: JSON.stringify({ range, values }) },
    );
    return res.json();
  },
});

export const sheetsCopyRange = defineUnit({
  key: 'sheets_copy_range',
  displayName: 'Copy Range',
  description: 'Copy data from one range to another within a spreadsheet.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sourceSheetName: z.string().meta({ title: 'Source Sheet' }),
    sourceRange: z.string().meta({ title: 'Source Range', description: 'A1 notation e.g. A1:D10' }),
    destSheetName: z.string().meta({ title: 'Destination Sheet' }),
    destStartCell: z.string().meta({
      title: 'Destination Start Cell',
      description: 'Top-left cell to paste into e.g. A1',
    }),
    pasteType: z
      .enum(['PASTE_VALUES', 'PASTE_NORMAL', 'PASTE_FORMAT', 'PASTE_NO_BORDERS', 'PASTE_FORMULA'])
      .default('PASTE_VALUES')
      .meta({
        title: 'Paste Type',
        description: 'Values only (default), All, Format only, or Formula',
      }),
  }),
  outputs: z.unknown(),
  loadOptions: {
    spreadsheetId: loadSpreadsheets,
    sourceSheetName: loadSheetTabsById,
    destSheetName: loadSheetTabsById,
  },
  run: async (ctx) => {
    const { spreadsheetId, sourceSheetName, sourceRange, destSheetName, destStartCell, pasteType } =
      ctx.inputs as {
        spreadsheetId: string;
        sourceSheetName: string;
        sourceRange: string;
        destSheetName: string;
        destStartCell: string;
        pasteType: string;
      };
    const [srcId, dstId] = await Promise.all([
      resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sourceSheetName),
      resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, destSheetName),
    ]);
    if (srcId === null || dstId === null) throw new Error('Sheet not found');
    const parseRange = (sheetId: number, a1: string) => {
      const [s, e] = a1.split(':');
      const col = colIndex;
      const row = rowIndex;
      return {
        sheetId,
        startRowIndex: row(s!),
        startColumnIndex: col(s!),
        endRowIndex: row(e ?? s!) + 1,
        endColumnIndex: col(e ?? s!) + 1,
      };
    };
    const dc = destStartCell;
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        copyPaste: {
          source: parseRange(srcId, sourceRange),
          destination: parseRange(dstId, `${dc}:${dc}`),
          pasteType,
        },
      },
    ]);
  },
});

export const sheetsSortRange = defineUnit({
  key: 'sheets_sort_range',
  displayName: 'Sort Range',
  description: 'Sort rows within a range by a chosen column, ascending or descending.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    range: z.string().meta({
      title: 'Range to Sort',
      description: 'A1 notation, exclude the header row e.g. A2:D100',
    }),
    sortColumnIndex: z
      .number()
      .int()
      .min(0)
      .meta({ title: 'Sort By Column (0-based)', description: '0 = column A, 1 = column B, etc.' }),
    ascending: z
      .boolean()
      .default(true)
      .meta({ title: 'Sort Order', description: 'true = A→Z / 0→9, false = Z→A / 9→0' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, range, sortColumnIndex, ascending } = ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    const [s, e] = range.split(':');
    const col = colIndex;
    const row = rowIndex;
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        sortRange: {
          range: {
            sheetId,
            startRowIndex: row(s!),
            startColumnIndex: col(s!),
            endRowIndex: row(e!) + 1,
            endColumnIndex: col(e!) + 1,
          },
          sortSpecs: [
            { dimensionIndex: sortColumnIndex, sortOrder: ascending ? 'ASCENDING' : 'DESCENDING' },
          ],
        },
      },
    ]);
  },
});

export const sheetsFormatCellRange = defineUnit({
  key: 'sheets_format_cell_range',
  displayName: 'Format Cell Range',
  description: 'Apply bold, italic, colors, or number formats to a cell range.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    range: z.string().meta({ title: 'Cell Range', description: 'A1 notation e.g. A1:D1 or A:A' }),
    bold: z.boolean().optional().meta({ title: 'Bold' }),
    italic: z.boolean().optional().meta({ title: 'Italic' }),
    strikethrough: z.boolean().optional().meta({ title: 'Strikethrough' }),
    backgroundColorHex: z
      .string()
      .optional()
      .meta({ title: 'Background Color', description: 'Hex color code e.g. #FFFF00 for yellow' }),
    foregroundColorHex: z
      .string()
      .optional()
      .meta({ title: 'Text Color', description: 'Hex color code e.g. #FF0000 for red' }),
    numberFormat: z
      .string()
      .optional()
      .meta({ title: 'Number Format', description: 'Pattern e.g. "$#,##0.00" or "yyyy-mm-dd"' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const {
      spreadsheetId,
      sheetName,
      range,
      bold,
      italic,
      strikethrough,
      backgroundColorHex,
      foregroundColorHex,
      numberFormat,
    } = ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    const hex = (h: string) => ({
      red: parseInt(h.slice(1, 3), 16) / 255,
      green: parseInt(h.slice(3, 5), 16) / 255,
      blue: parseInt(h.slice(5, 7), 16) / 255,
    });
    const [s, e] = range.split(':');
    const col = colIndex;
    const row = rowIndex;
    const gridRange = {
      sheetId,
      startRowIndex: row(s!),
      startColumnIndex: col(s!),
      endRowIndex: row(e ?? s!) + 1,
      endColumnIndex: col(e ?? s!) + 1,
    };
    const fmt: Record<string, unknown> = {};
    const fields: string[] = [];
    if (
      bold !== undefined ||
      italic !== undefined ||
      strikethrough !== undefined ||
      foregroundColorHex
    ) {
      fmt.textFormat = {
        ...(bold !== undefined && { bold }),
        ...(italic !== undefined && { italic }),
        ...(strikethrough !== undefined && { strikethrough }),
        ...(foregroundColorHex && { foregroundColor: hex(foregroundColorHex) }),
      };
      fields.push('userEnteredFormat.textFormat');
    }
    if (backgroundColorHex) {
      fmt.backgroundColor = hex(backgroundColorHex);
      fields.push('userEnteredFormat.backgroundColor');
    }
    if (numberFormat) {
      fmt.numberFormat = { type: 'NUMBER', pattern: numberFormat };
      fields.push('userEnteredFormat.numberFormat');
    }
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        repeatCell: {
          range: gridRange,
          cell: { userEnteredFormat: fmt },
          fields: fields.join(','),
        },
      },
    ]);
  },
});

export const sheetsSetDataValidation = defineUnit({
  key: 'sheets_set_data_validation',
  displayName: 'Set Data Validation',
  description: 'Restrict cell input with dropdown lists, number ranges, or date checks.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    range: z
      .string()
      .meta({ title: 'Cell Range', description: 'Range to apply validation to e.g. B2:B100' }),
    validationType: z
      .enum(['ONE_OF_LIST', 'ONE_OF_RANGE', 'NUMBER_BETWEEN', 'TEXT_CONTAINS', 'DATE_IS_VALID'])
      .meta({ title: 'Validation Type' }),
    values: z.array(z.string()).meta({
      title: 'Values / Conditions',
      description:
        'For ONE_OF_LIST: list of allowed values. For NUMBER_BETWEEN: [min, max]. For TEXT_CONTAINS: [substring].',
    }),
    strict: z.boolean().default(true).meta({
      title: 'Reject Invalid Input',
      description: 'true = block invalid values, false = show warning only',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, range, validationType, values, strict } = ctx.inputs as {
      spreadsheetId: string;
      sheetName: string;
      range: string;
      validationType: string;
      values: string[];
      strict: boolean;
    };
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    const [s, e] = range.split(':');
    const col = colIndex;
    const row = rowIndex;
    const gridRange = {
      sheetId,
      startRowIndex: row(s!),
      startColumnIndex: col(s!),
      endRowIndex: row(e ?? s!) + 1,
      endColumnIndex: col(e ?? s!) + 1,
    };
    const condition =
      validationType === 'ONE_OF_LIST'
        ? { type: 'ONE_OF_LIST', values: values.map((v) => ({ userEnteredValue: v })) }
        : { type: validationType, values: values.map((v) => ({ userEnteredValue: v })) };
    return batchUpdate(ctx.fetch as never, jsonH(ctx), spreadsheetId, [
      {
        setDataValidation: { range: gridRange, rule: { condition, strict, showCustomUi: true } },
      },
    ]);
  },
});

export const sheetsUpdateValues = defineUnit({
  key: 'sheets_update_values',
  displayName: 'Update Spreadsheet Row(s)',
  description: 'Write values into a specific range, replacing existing data.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    range: z.string().meta({ title: 'Range', description: 'A1 notation e.g. Sheet1!A2:C5' }),
    values: z
      .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
      .min(1)
      .meta({
        title: 'Values',
        description: '2-D array of values — outer array = rows, inner array = cells',
      }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, range: loadSheetTabs },
  run: async (ctx) => {
    const { spreadsheetId, range, values } = ctx.inputs as {
      spreadsheetId: string;
      range: string;
      values: unknown[][];
    };
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      { method: 'PUT', headers: jsonH(ctx), body: JSON.stringify({ range, values }) },
    );
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// FORMAT ROW / CONDITIONAL FORMATTING (Zapier parity additions)
// ═══════════════════════════════════════════════════════════════════════════════

/** "#RRGGBB" → Sheets API color object (0–1 channels). */
function hexColor(h: string): { red: number; green: number; blue: number } {
  const clean = h.replace(/^#/, '');
  return {
    red: parseInt(clean.slice(0, 2), 16) / 255,
    green: parseInt(clean.slice(2, 4), 16) / 255,
    blue: parseInt(clean.slice(4, 6), 16) / 255,
  };
}

/**
 * 0-based column index from an A1 token (cell or column). Handles multi-letter
 * columns (AA, AB, …), `$` absolute markers, and a leading `Sheet!` prefix. The
 * previous naive parse read only the first letter, collapsing every column past
 * Z onto column A and silently mis-targeting ranges.
 */
function colIndex(token: string): number {
  const letters = token
    .replace(/^.*!/, '')
    .replace(/[^A-Za-z]/g, '')
    .toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** 0-based row index from an A1 token; strips a `Sheet!` prefix and non-digits. */
function rowIndex(token: string): number {
  return parseInt(token.replace(/^.*!/, '').replace(/\D/g, ''), 10) - 1;
}

/** Parse an A1 range like "A1:D10" (or single "A1") into a GridRange. */
function a1ToGridRange(sheetId: number, a1: string): Record<string, number> {
  const [s, e] = a1.split(':');
  const col = colIndex;
  const row = rowIndex;
  return {
    sheetId,
    startRowIndex: row(s!),
    startColumnIndex: col(s!),
    endRowIndex: row(e ?? s!) + 1,
    endColumnIndex: col(e ?? s!) + 1,
  };
}

export const sheetsFormatRow = defineUnit({
  key: 'sheets_format_row',
  displayName: 'Format Spreadsheet Row',
  description: 'Apply bold, background color, and text color to an entire row.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    rowNumber: z.number().int().min(1).meta({
      title: 'Row Number',
      description: 'Which row to format (1 = header, 2 = first data row)',
    }),
    bold: z.boolean().optional().meta({ title: 'Bold' }),
    italic: z.boolean().optional().meta({ title: 'Italic' }),
    strikethrough: z.boolean().optional().meta({ title: 'Strikethrough' }),
    backgroundColorHex: z
      .string()
      .optional()
      .meta({ title: 'Background Color', description: 'Hex color code e.g. #FFFF00 for yellow' }),
    foregroundColorHex: z
      .string()
      .optional()
      .meta({ title: 'Text Color', description: 'Hex color code e.g. #FF0000 for red' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const {
      spreadsheetId,
      sheetName,
      rowNumber,
      bold,
      italic,
      strikethrough,
      backgroundColorHex,
      foregroundColorHex,
    } = ctx.inputs;
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);
    const fmt: Record<string, unknown> = {};
    const fields: string[] = [];
    if (
      bold !== undefined ||
      italic !== undefined ||
      strikethrough !== undefined ||
      foregroundColorHex
    ) {
      fmt.textFormat = {
        ...(bold !== undefined && { bold }),
        ...(italic !== undefined && { italic }),
        ...(strikethrough !== undefined && { strikethrough }),
        ...(foregroundColorHex && { foregroundColor: hexColor(foregroundColorHex) }),
      };
      fields.push('userEnteredFormat.textFormat');
    }
    if (backgroundColorHex) {
      fmt.backgroundColor = hexColor(backgroundColorHex);
      fields.push('userEnteredFormat.backgroundColor');
    }
    if (fields.length === 0) {
      throw new Error(
        'Specify at least one format option (bold, background color, or text color).',
      );
    }
    // Scope to the whole row: omitting start/end column index = the entire row width.
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({
          requests: [
            {
              repeatCell: {
                range: { sheetId, startRowIndex: rowNumber - 1, endRowIndex: rowNumber },
                cell: { userEnteredFormat: fmt },
                fields: fields.join(','),
              },
            },
          ],
        }),
      },
    );
    await assertOk(res, { provider: 'Google Sheets', action: 'format row' });
    return res.json();
  },
});

export const sheetsCreateConditionalFormatRule = defineUnit({
  key: 'sheets_create_conditional_format_rule',
  displayName: 'Create Conditional Formatting Rule',
  description: 'Add a conditional formatting rule that highlights cells matching a condition.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    range: z
      .string()
      .meta({ title: 'Range', description: 'A1 notation to apply the rule to e.g. A2:A100' }),
    conditionType: z
      .enum([
        'NUMBER_GREATER',
        'NUMBER_GREATER_THAN_EQ',
        'NUMBER_LESS',
        'NUMBER_LESS_THAN_EQ',
        'NUMBER_EQ',
        'NUMBER_NOT_EQ',
        'NUMBER_BETWEEN',
        'NUMBER_NOT_BETWEEN',
        'TEXT_CONTAINS',
        'TEXT_NOT_CONTAINS',
        'TEXT_STARTS_WITH',
        'TEXT_ENDS_WITH',
        'TEXT_EQ',
        'BLANK',
        'NOT_BLANK',
        'DATE_AFTER',
        'DATE_BEFORE',
      ])
      .meta({ title: 'Condition Type' }),
    conditionValues: z.array(z.string()).default([]).meta({
      title: 'Condition Value(s)',
      description:
        'Value(s) for the condition. Most types take one value; BETWEEN takes two. Leave empty for BLANK / NOT_BLANK.',
    }),
    backgroundColorHex: z.string().meta({
      title: 'Background Color',
      description: 'Hex color applied to matching cells e.g. #FFEB3B',
    }),
    foregroundColorHex: z
      .string()
      .optional()
      .meta({ title: 'Text Color', description: 'Optional hex text color for matching cells' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets, sheetName: loadSheetTabs },
  run: async (ctx) => {
    const {
      spreadsheetId,
      sheetName,
      range,
      conditionType,
      conditionValues,
      backgroundColorHex,
      foregroundColorHex,
    } = ctx.inputs as {
      spreadsheetId: string;
      sheetName: string;
      range: string;
      conditionType: string;
      conditionValues: string[];
      backgroundColorHex: string;
      foregroundColorHex?: string;
    };
    const sheetId = await resolveSheetId(ctx.fetch as never, auth(ctx), spreadsheetId, sheetName);
    if (sheetId === null) throw new Error(`Sheet "${sheetName}" not found`);

    // Append the new rule after any existing rules on this sheet (Zapier-style),
    // rather than prepending at index 0 which reverse-orders repeated runs.
    let ruleIndex = 0;
    const cfRes = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets(properties.sheetId,conditionalFormats)`,
      { headers: auth(ctx) },
    );
    if (cfRes.status >= 200 && cfRes.status < 300) {
      const cfBody = await cfRes.json<{
        sheets?: { properties?: { sheetId?: number }; conditionalFormats?: unknown[] }[];
      }>();
      const target = (cfBody.sheets ?? []).find((s) => s.properties?.sheetId === sheetId);
      ruleIndex = target?.conditionalFormats?.length ?? 0;
    }

    const needsNoValue = conditionType === 'BLANK' || conditionType === 'NOT_BLANK';
    const condition: Record<string, unknown> = { type: conditionType };
    if (!needsNoValue) {
      condition.values = (conditionValues ?? []).map((v) => ({ userEnteredValue: v }));
    }
    const format: Record<string, unknown> = { backgroundColor: hexColor(backgroundColorHex) };
    if (foregroundColorHex) {
      format.textFormat = { foregroundColor: hexColor(foregroundColorHex) };
    }
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({
          requests: [
            {
              addConditionalFormatRule: {
                index: ruleIndex,
                rule: {
                  ranges: [a1ToGridRange(sheetId, range)],
                  booleanRule: { condition, format },
                },
              },
            },
          ],
        }),
      },
    );
    await assertOk(res, { provider: 'Google Sheets', action: 'create conditional format rule' });
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// FIND-OR-CREATE (Zapier parity additions)
// ═══════════════════════════════════════════════════════════════════════════════

export const sheetsFindOrCreateWorksheet = defineUnit({
  key: 'sheets_find_or_create_worksheet',
  displayName: 'Find or Create Worksheet',
  description: 'Find a worksheet tab by title; if it does not exist, create it.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetTitle: z
      .string()
      .meta({ title: 'Sheet Title', description: 'Title of the worksheet to find or create' }),
  }),
  outputs: z.unknown(),
  loadOptions: { spreadsheetId: loadSpreadsheets },
  run: async (ctx) => {
    const { spreadsheetId, sheetTitle } = ctx.inputs;
    const lookup = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties`,
      { headers: auth(ctx) },
    );
    await assertOk(lookup, { provider: 'Google Sheets', action: 'find worksheet' });
    const body = await lookup.json<{
      sheets?: { properties: { title: string; sheetId: number; index: number } }[];
    }>();
    const existing = body.sheets?.find((s) => s.properties.title === sheetTitle);
    if (existing) {
      return { found: true, created: false, sheet: existing.properties };
    }
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: jsonH(ctx),
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: sheetTitle } } }] }),
      },
    );
    await assertOk(res, { provider: 'Google Sheets', action: 'create worksheet' });
    const created = await res.json<{
      replies?: { addSheet?: { properties: unknown } }[];
    }>();
    return {
      found: false,
      created: true,
      sheet: created.replies?.[0]?.addSheet?.properties ?? null,
    };
  },
});

export const sheetsFindOrCreateRow = defineUnit({
  key: 'sheets_find_or_create_row',
  displayName: 'Find or Create Spreadsheet Row',
  description:
    'Find the first row where a column matches a value; if none matches, append a new row.',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    spreadsheetId: z.string().meta({ title: 'Spreadsheet' }),
    sheetName: z.string().meta({ title: 'Sheet Tab' }),
    lookupColumn: z
      .string()
      .meta({ title: 'Lookup Column', description: 'Column header to search in' }),
    lookupValue: z.string().meta({ title: 'Lookup Value', description: 'Value to search for' }),
    values: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).meta({
      title: 'New Row Values',
      description: 'Cell values left to right, used only when no matching row is found',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: {
    spreadsheetId: loadSpreadsheets,
    sheetName: loadSheetTabs,
    lookupColumn: loadColumnHeaders,
  },
  run: async (ctx) => {
    const { spreadsheetId, sheetName, lookupColumn, lookupValue, values } = ctx.inputs as {
      spreadsheetId: string;
      sheetName: string;
      lookupColumn: string;
      lookupValue: string;
      values: unknown[];
    };
    const read = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}?valueRenderOption=UNFORMATTED_VALUE`,
      { headers: auth(ctx) },
    );
    await assertOk(read, { provider: 'Google Sheets', action: 'lookup row' });
    const body = await read.json<{ values?: unknown[][] }>();
    const all = body.values ?? [];
    const headers = (all[0] as string[] | undefined) ?? [];
    const colIdx = headers.indexOf(lookupColumn);
    // Guard against a mistyped/missing column silently appending a duplicate row.
    if (colIdx === -1) {
      throw new Error(
        `Lookup column "${lookupColumn}" was not found in the header row` +
          (headers.length
            ? ` (columns: ${headers.join(', ')})`
            : ' (the sheet has no header row)') +
          '. Check the column name, or add a header row.',
      );
    }
    {
      for (let i = 1; i < all.length; i++) {
        const row = all[i]!;
        if (cellStr(row[colIdx]) === lookupValue) {
          const obj: Record<string, unknown> = { rowNumber: i + 1 };
          headers.forEach((h, j) => {
            obj[h || `col_${j}`] = row[j] ?? null;
          });
          return { found: true, created: false, row: obj, rowNumber: i + 1 };
        }
      }
    }
    const params = new URLSearchParams({
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
    });
    const res = await ctx.fetch(
      `${SHEETS}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(sheetName)}:append?${params.toString()}`,
      { method: 'POST', headers: jsonH(ctx), body: JSON.stringify({ values: [values] }) },
    );
    await assertOk(res, { provider: 'Google Sheets', action: 'create row' });
    const appended = await res.json();
    return { found: false, created: true, result: appended };
  },
});
