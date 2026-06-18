/**
 * PostgreSQL actions. Every unit opens a pooled `pg` connection via the helpers
 * in {@link ./client.ts} using the decrypted connection credentials, runs a
 * parameterized query, and returns the rows. Identifiers (tables/columns) are
 * validated and quoted; all data values are bound as parameters.
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem } from '@ncb/sdk';
import type { QueryResult } from 'pg';
import {
  buildDelete,
  buildInsert,
  buildSelect,
  buildUpdate,
  runQuery,
  toPgError,
  type Row,
} from './client.js';

const AUTH = { type: 'postgres', required: true } as const;

/** Shared output shape for everything that returns rows. */
const queryOutputs = z.object({
  rows: z.array(z.unknown()),
  rowCount: z.number().nullable(),
  command: z.string().optional(),
  fields: z.array(z.string()).optional(),
});

function shapeResult(res: QueryResult<Row>): z.infer<typeof queryOutputs> {
  return {
    rows: res.rows,
    rowCount: res.rowCount,
    command: res.command,
    fields: res.fields?.map((field) => field.name),
  };
}

// ─── loadOptions (also used by the trigger) ────────────────────────────────────

interface TableRow {
  table_schema: string;
  table_name: string;
}

/** Enumerate user tables and views for the table-picker dropdown. */
export async function loadTables(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const res = await runQuery<TableRow>(
    ctx.connection,
    `SELECT table_schema, table_name
       FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        AND table_type IN ('BASE TABLE', 'VIEW')
      ORDER BY table_schema, table_name`,
  );
  return res.rows.map((r) => {
    const qualified = `${r.table_schema}.${r.table_name}`;
    return {
      label: r.table_schema === 'public' ? r.table_name : qualified,
      value: qualified,
    };
  });
}

/** Enumerate columns for the table currently selected in `dependsOn.table`. */
export async function loadColumns(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const selected = ctx.dependsOn.table;
  if (typeof selected !== 'string' || selected.length === 0) return [];
  const dot = selected.indexOf('.');
  const schema = dot >= 0 ? selected.slice(0, dot) : null;
  const table = dot >= 0 ? selected.slice(dot + 1) : selected;
  // An unqualified name resolves in the active schema, mirroring how the query
  // itself would resolve it — otherwise a same-named table in another schema
  // would leak its columns into the dropdown.
  const res = await runQuery<{ column_name: string }>(
    ctx.connection,
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_name = $1
        AND table_schema = COALESCE($2, current_schema())
      ORDER BY ordinal_position`,
    [table, schema],
  );
  return res.rows.map((r) => ({ label: r.column_name, value: r.column_name }));
}

// ─── Actions ───────────────────────────────────────────────────────────────────

export const executeQuery = defineUnit({
  key: 'execute_query',
  displayName: 'Execute Query',
  description:
    'Run an arbitrary SQL statement with optional parameters. Use $1, $2, … ' +
    'placeholders and supply the values in Parameters to stay injection-safe.',
  category: 'data',
  version: 1,
  auth: AUTH,
  inputs: z.object({
    sql: z
      .string()
      .min(1)
      .meta({ title: 'SQL', description: 'SQL statement. Use $1, $2 … for parameters.' }),
    params: z.array(z.unknown()).optional().meta({
      title: 'Parameters',
      description: 'Values bound to $1, $2 … in order. Leave empty for none.',
    }),
  }),
  outputs: queryOutputs,
  run: async (ctx) => {
    try {
      const res = await runQuery(ctx.connection, ctx.inputs.sql, ctx.inputs.params ?? []);
      return shapeResult(res);
    } catch (err) {
      throw toPgError('query', err);
    }
  },
});

export const findRows = defineUnit({
  key: 'find_rows',
  displayName: 'Find Rows',
  description: 'Select rows from a table, optionally filtered by equality on one or more columns.',
  category: 'data',
  version: 1,
  auth: AUTH,
  inputs: z.object({
    table: z.string().min(1).meta({ title: 'Table', description: 'Table to read from.' }),
    where: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Filter',
      description: 'Column = value pairs, combined with AND. Leave empty to return all rows.',
    }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(100)
      .meta({ title: 'Limit', description: 'Maximum rows to return (1–1000).' }),
    orderBy: z
      .string()
      .optional()
      .meta({ title: 'Order By', description: 'Optional column to sort by.' }),
    orderDir: z
      .enum(['asc', 'desc'])
      .default('asc')
      .meta({ title: 'Order Direction', description: 'Sort direction when Order By is set.' }),
  }),
  outputs: queryOutputs,
  loadOptions: { table: loadTables, where: loadColumns, orderBy: loadColumns },
  run: async (ctx) => {
    try {
      const { text, values } = buildSelect(ctx.inputs.table, ctx.inputs.where ?? {}, {
        limit: ctx.inputs.limit,
        ...(ctx.inputs.orderBy ? { orderBy: ctx.inputs.orderBy } : {}),
        orderDir: ctx.inputs.orderDir,
      });
      const res = await runQuery(ctx.connection, text, values);
      return shapeResult(res);
    } catch (err) {
      throw toPgError('find rows', err);
    }
  },
});

export const insertRow = defineUnit({
  key: 'insert_row',
  displayName: 'Insert Row',
  description: 'Insert a row into a table and return the inserted row.',
  category: 'data',
  version: 1,
  auth: AUTH,
  inputs: z.object({
    table: z.string().min(1).meta({ title: 'Table', description: 'Table to insert into.' }),
    values: z
      .record(z.string(), z.unknown())
      .meta({ title: 'Values', description: 'Column = value pairs to insert.' }),
  }),
  outputs: queryOutputs,
  loadOptions: { table: loadTables, values: loadColumns },
  run: async (ctx) => {
    try {
      const { text, values } = buildInsert(ctx.inputs.table, ctx.inputs.values);
      const res = await runQuery(ctx.connection, text, values);
      return shapeResult(res);
    } catch (err) {
      throw toPgError('insert', err);
    }
  },
});

export const updateRow = defineUnit({
  key: 'update_row',
  displayName: 'Update Rows',
  description:
    'Update rows matching a filter and return the updated rows. A non-empty filter is required.',
  category: 'data',
  version: 1,
  auth: AUTH,
  inputs: z.object({
    table: z.string().min(1).meta({ title: 'Table', description: 'Table to update.' }),
    values: z
      .record(z.string(), z.unknown())
      .meta({ title: 'Set', description: 'Column = value pairs to set.' }),
    where: z.record(z.string(), z.unknown()).meta({
      title: 'Filter',
      description: 'Column = value pairs identifying which rows to update (required).',
    }),
  }),
  outputs: queryOutputs,
  loadOptions: { table: loadTables, values: loadColumns, where: loadColumns },
  run: async (ctx) => {
    try {
      const { text, values } = buildUpdate(ctx.inputs.table, ctx.inputs.values, ctx.inputs.where);
      const res = await runQuery(ctx.connection, text, values);
      return shapeResult(res);
    } catch (err) {
      throw toPgError('update', err);
    }
  },
});

export const deleteRow = defineUnit({
  key: 'delete_row',
  displayName: 'Delete Rows',
  description:
    'Delete rows matching a filter and return the deleted rows. A non-empty filter is required.',
  category: 'data',
  version: 1,
  auth: AUTH,
  inputs: z.object({
    table: z.string().min(1).meta({ title: 'Table', description: 'Table to delete from.' }),
    where: z.record(z.string(), z.unknown()).meta({
      title: 'Filter',
      description: 'Column = value pairs identifying which rows to delete (required).',
    }),
  }),
  outputs: queryOutputs,
  loadOptions: { table: loadTables, where: loadColumns },
  run: async (ctx) => {
    try {
      const { text, values } = buildDelete(ctx.inputs.table, ctx.inputs.where);
      const res = await runQuery(ctx.connection, text, values);
      return shapeResult(res);
    } catch (err) {
      throw toPgError('delete', err);
    }
  },
});

export const postgresUnits = [executeQuery, findRows, insertRow, updateRow, deleteRow] as const;
