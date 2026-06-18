import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

/**
 * Minimal RFC 4180-ish CSV parser. Handles quoted fields, embedded delimiters,
 * escaped quotes (""), and CRLF/CR/LF line endings. Returns a 2-D array of rows.
 * `delimiter` is a single character; anything longer falls back to its first char.
 */
function parseCsv(text: string, delimiter: string): string[][] {
  const delim = delimiter && delimiter.length > 0 ? delimiter[0]! : ',';
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let i = 0;

  const pushField = (): void => {
    row.push(field);
    field = '';
  };
  const pushRow = (): void => {
    pushField();
    rows.push(row);
    row = [];
  };

  while (i < text.length) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        } // escaped quote
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === delim) {
      pushField();
      i++;
      continue;
    }
    if (c === '\r') {
      if (text[i + 1] === '\n') i++;
      pushRow();
      i++;
      continue;
    }
    if (c === '\n') {
      pushRow();
      i++;
      continue;
    }
    field += c;
    i++;
  }
  // Flush trailing field/row unless the input ended exactly on a newline.
  if (field !== '' || row.length > 0) pushRow();
  return rows;
}

export const csvParse = defineUnit({
  key: 'csv_parse',
  displayName: 'Import CSV',
  description:
    'Parse CSV text into rows (line items). With a header row, each row becomes an object keyed by column name.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    csv: z.string().default('').meta({ title: 'CSV Text' }),
    delimiter: z
      .string()
      .default(',')
      .meta({ title: 'Delimiter', description: 'Single character, default ","' }),
    hasHeader: z.boolean().default(true).meta({ title: 'First row is a header' }),
    trim: z.boolean().default(true).meta({ title: 'Trim cell whitespace' }),
  }),
  outputs: z.object({
    headers: z.array(z.string()),
    rows: z.array(z.unknown()),
    count: z.number().int(),
  }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const ci = ctx.inputs as {
      csv?: string;
      delimiter?: string;
      hasHeader?: boolean;
      trim?: boolean;
    };
    // Mirror the schema defaults so the unit is safe even if called without them.
    const csv = ci.csv ?? '';
    const delimiter = ci.delimiter ?? ',';
    const hasHeader = ci.hasHeader ?? true;
    const trim = ci.trim ?? true;
    const raw = parseCsv(csv, delimiter);
    const clean = (cell: string): string => (trim ? cell.trim() : cell);
    const matrix = raw.map((r) => r.map(clean));

    if (matrix.length === 0) return { headers: [], rows: [], count: 0 };

    if (!hasHeader) {
      return { headers: [], rows: matrix, count: matrix.length };
    }

    const headers = matrix[0]!;
    const rows = matrix.slice(1).map((r) => {
      const obj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        obj[h] = r[idx] ?? '';
      });
      return obj;
    });
    return { headers, rows, count: rows.length };
  },
});
