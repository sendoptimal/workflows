/**
 * Polling trigger — emits once per new row in a table.
 *
 * The user picks a table and a monotonically increasing "tracking column"
 * (an incrementing id or a created/updated timestamp). On each tick we fetch
 * rows whose tracking value is greater than the last one we saw and advance the
 * cursor to the newest value.
 *
 * On first activation we record the current maximum without emitting, so an
 * existing table doesn't flood the flow with a backfill. An empty table records
 * an empty-baseline sentinel so that the very first rows still emit.
 *
 * Limitation: the cursor uses a strict `>` comparison, so rows sharing the exact
 * boundary tracking value (e.g. two rows with an identical timestamp written
 * across two ticks) can be missed — pick a unique, strictly-increasing column
 * (a serial/identity id is ideal).
 */
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';
import { qualifyTable, quoteIdent, runQuery, type Row } from './client.js';
import { loadColumns, loadTables } from './units.js';

const POLL_LIMIT = 500;
/** Sentinel cursor meaning "baseline established on an empty table". */
const EMPTY_BASELINE = '';
/**
 * Alias under which we select the tracking column cast to `text`. We take the
 * cursor from this canonical, full-precision text rather than the driver-parsed
 * value: `pg` parses timestamps into JS `Date` (millisecond resolution), which
 * would truncate a microsecond-precision `timestamp` column — colliding the
 * dedupe key of two rows in the same millisecond and dropping the later event.
 * The `::text` cast preserves the exact value and is a valid input literal for
 * the column's type, so binding it back as `$1` compares with full precision.
 */
const CURSOR_ALIAS = '__ncb_cursor';

const sampleSchema = z.object({
  row: z.record(z.string(), z.unknown()),
  cursor: z.string(),
});
type Sample = z.infer<typeof sampleSchema>;

export const newRow = defineTrigger<typeof sampleSchema>({
  key: 'new_row',
  displayName: 'New Row',
  description: 'Fires when a new row appears in a table, tracked by an increasing column.',
  type: 'polling',
  inputs: z.object({
    table: z.string().min(1).meta({ title: 'Table', description: 'Table to watch.' }),
    trackingColumn: z
      .string()
      .min(1)
      .meta({
        title: 'Tracking Column',
        description:
          'A column that strictly increases for new rows — an auto-increment id or a ' +
          'created-at timestamp. New rows are detected by this column.',
      }),
  }),
  loadOptions: { table: loadTables, trackingColumn: loadColumns },
  sampleSchema,
  dedupeKey: (s) => s.cursor,
  poll: async (ctx: PollContext): Promise<PollResult<Sample>> => {
    const table = ctx.nodeInputs.table;
    const trackingColumn = ctx.nodeInputs.trackingColumn;
    if (
      typeof table !== 'string' ||
      !table ||
      typeof trackingColumn !== 'string' ||
      !trackingColumn
    ) {
      return { items: [], nextCursor: ctx.cursor };
    }

    try {
      const tableSql = qualifyTable(table);
      const colSql = quoteIdent(trackingColumn);

      const cursorAlias = quoteIdent(CURSOR_ALIAS);

      // First activation: baseline to the current max without emitting. Cast to
      // text so the cursor keeps full precision (see CURSOR_ALIAS).
      if (ctx.cursor === null) {
        const res = await runQuery<{ max: string | null }>(
          ctx.connection,
          `SELECT MAX(${colSql})::text AS max FROM ${tableSql}`,
        );
        const max = res.rows[0]?.max ?? null;
        return { items: [], nextCursor: max ?? EMPTY_BASELINE };
      }

      // Subsequent polls: fetch rows past the cursor. An empty-baseline cursor
      // has no lower bound, so the first rows on a previously-empty table emit.
      // `$1` is bound as text and coerced back to the column's type by Postgres.
      const hasBound = ctx.cursor !== EMPTY_BASELINE;
      const where = hasBound ? `WHERE ${colSql} > $1` : '';
      const params = hasBound ? [ctx.cursor] : [];
      const res = await runQuery<Row & { [CURSOR_ALIAS]: string }>(
        ctx.connection,
        `SELECT *, ${colSql}::text AS ${cursorAlias} FROM ${tableSql} ${where} ` +
          `ORDER BY ${colSql} ASC LIMIT ${POLL_LIMIT}`,
        params,
      );

      if (res.rows.length === 0) return { items: [], nextCursor: ctx.cursor };

      const items: Sample[] = res.rows.map((raw) => {
        // Drop the synthetic cursor column from the emitted row.
        const { [CURSOR_ALIAS]: cursor, ...row } = raw;
        return { row, cursor: String(cursor) };
      });
      const nextCursor = items[items.length - 1]?.cursor ?? ctx.cursor;
      return { items, nextCursor };
    } catch {
      // A poll failing (transient network blip, lock timeout, restart) must not
      // crash the worker. Skip this tick and retry on the next interval with the
      // cursor unchanged — no rows are lost because the cursor only advances on
      // a successful fetch.
      return { items: [], nextCursor: ctx.cursor };
    }
  },
});

export const postgresTriggers = [newRow] as const;
