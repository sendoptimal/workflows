/**
 * Postgres connectivity for the pack.
 *
 * This is the one pack that does NOT talk to its provider over `ctx.fetch`
 * (which is http(s)-only and SSRF-guarded). Postgres speaks a raw TCP wire
 * protocol, so we use the `pg` driver directly. `run()`, `loadOptions()` and
 * `poll()` all receive the decrypted `connection` but no DB handle, so every
 * entry point opens its connection through {@link withClient} here.
 *
 * Connections are pooled and reused across invocations: the worker is a
 * long-lived process, and opening a fresh TCP+TLS connection per step would be
 * wasteful. Pools are keyed by the resolved connection config and cap out at a
 * few clients with a short idle timeout, so idle connections drain on their own.
 *
 * Security notes:
 *  - All data values flow through parameterized queries ($1, $2, …).
 *  - Identifiers (table/column names) CANNOT be parameterized, so they are
 *    validated and double-quoted via {@link quoteIdent} / {@link qualifyTable}.
 *  - A `statement_timeout` and `connectionTimeoutMillis` bound every query.
 *  - Credentials are never logged.
 */
import pg from 'pg';
import type { PoolClient, PoolConfig, QueryResult, QueryResultRow } from 'pg';
import { getConnectionField } from '@ncb/sdk';

const { Pool } = pg;

const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const POOL_MAX_CLIENTS = 4;
const POOL_IDLE_TIMEOUT_MS = 30_000;

/** A row keyed by column name — Postgres results are dynamic. */
export type Row = Record<string, unknown>;

// ─── Identifier safety ────────────────────────────────────────────────────────

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/**
 * Double-quote a single SQL identifier so it can be embedded safely. Postgres
 * identifiers can't be parameter-bound, so we validate the shape and escape any
 * embedded quotes (`"` → `""`). Throws on anything that isn't a plausible
 * identifier, which keeps obviously-malicious input out of the SQL text.
 */
export function quoteIdent(name: string): string {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('Empty SQL identifier.');
  }
  if (name.length > 63 || !IDENT_RE.test(name)) {
    throw new Error(`Invalid SQL identifier "${name}". Use letters, digits and underscores only.`);
  }
  return `"${name.replace(/"/g, '""')}"`;
}

/** Quote a possibly schema-qualified table reference (`schema.table` or `table`). */
export function qualifyTable(table: string): string {
  if (typeof table !== 'string' || table.length === 0) {
    throw new Error('Table name is required.');
  }
  return table
    .split('.')
    .map((part) => quoteIdent(part))
    .join('.');
}

// ─── Pure SQL builders (unit logic; unit-tested without a live DB) ─────────────

export interface SqlQuery {
  text: string;
  values: unknown[];
}

/**
 * Build a `WHERE` clause from an equality map. `null` values become `IS NULL`
 * (no bind), everything else binds a positional parameter. `startIndex` is the
 * next `$n` to use so callers can compose it after a `SET`/`VALUES` clause.
 */
function buildWhere(
  where: Row,
  startIndex: number,
): { clause: string; values: unknown[]; nextIndex: number } {
  const parts: string[] = [];
  const values: unknown[] = [];
  let i = startIndex;
  for (const [col, val] of Object.entries(where)) {
    if (val === null) {
      parts.push(`${quoteIdent(col)} IS NULL`);
    } else {
      parts.push(`${quoteIdent(col)} = $${i}`);
      values.push(val);
      i += 1;
    }
  }
  return { clause: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', values, nextIndex: i };
}

export interface SelectOptions {
  limit?: number;
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
}

export function buildSelect(table: string, where: Row, opts: SelectOptions = {}): SqlQuery {
  const { clause, values } = buildWhere(where, 1);
  let text = `SELECT * FROM ${qualifyTable(table)}${clause}`;
  if (opts.orderBy) {
    const dir = opts.orderDir === 'desc' ? 'DESC' : 'ASC';
    text += ` ORDER BY ${quoteIdent(opts.orderBy)} ${dir}`;
  }
  if (opts.limit !== undefined) {
    if (!Number.isInteger(opts.limit) || opts.limit < 0) {
      throw new Error('limit must be a non-negative integer.');
    }
    text += ` LIMIT ${opts.limit}`;
  }
  return { text, values };
}

export function buildInsert(table: string, values: Row): SqlQuery {
  const cols = Object.keys(values);
  if (cols.length === 0) throw new Error('insert requires at least one column value.');
  const placeholders = cols.map((_, i) => `$${i + 1}`);
  const text =
    `INSERT INTO ${qualifyTable(table)} (${cols.map(quoteIdent).join(', ')}) ` +
    `VALUES (${placeholders.join(', ')}) RETURNING *`;
  return { text, values: cols.map((c) => values[c]) };
}

export function buildUpdate(table: string, values: Row, where: Row): SqlQuery {
  const cols = Object.keys(values);
  if (cols.length === 0) throw new Error('update requires at least one column to set.');
  if (Object.keys(where).length === 0) {
    throw new Error('update requires a non-empty WHERE filter (refusing to update every row).');
  }
  const setParts = cols.map((c, i) => `${quoteIdent(c)} = $${i + 1}`);
  const setValues = cols.map((c) => values[c]);
  const { clause, values: whereValues } = buildWhere(where, cols.length + 1);
  const text = `UPDATE ${qualifyTable(table)} SET ${setParts.join(', ')}${clause} RETURNING *`;
  return { text, values: [...setValues, ...whereValues] };
}

export function buildDelete(table: string, where: Row): SqlQuery {
  if (Object.keys(where).length === 0) {
    throw new Error('delete requires a non-empty WHERE filter (refusing to delete every row).');
  }
  const { clause, values } = buildWhere(where, 1);
  const text = `DELETE FROM ${qualifyTable(table)}${clause} RETURNING *`;
  return { text, values };
}

// ─── Connection config ─────────────────────────────────────────────────────────

/**
/**
 * Strip SSL-related params (`sslmode`, `ssl`, `sslcert`, `sslkey`,
 * `sslrootcert`) from a connection string so the pack's SSL Mode setting is the
 * single source of truth. Without this, `pg` parses the connection string and
 * lets any `sslmode` it carries override the explicit `ssl` config we pass —
 * silently downgrading (or upgrading) what the user picked in the SSL Mode
 * dropdown (see pg-connection-string: it sets `ssl` whenever an ssl param is
 * present, and connection-parameters.js Object.assigns the parsed result over
 * our config). Only the query portion is touched; the authority (and any
 * password in it) is left byte-for-byte intact.
 */
export function stripSslParams(connectionString: string): string {
  const SSL_KEYS = ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert'];
  const qIndex = connectionString.indexOf('?');
  if (qIndex < 0) {
    // libpq key=value DSN form (`host=… sslmode=…`) — strip ssl tokens if any.
    if (/\bssl(mode|cert|key|rootcert)?=/.test(connectionString)) {
      return connectionString.replace(/\s*\bssl(mode|cert|key|rootcert)?=\S+/g, '').trim();
    }
    return connectionString;
  }
  const base = connectionString.slice(0, qIndex);
  const params = new URLSearchParams(connectionString.slice(qIndex + 1));
  let changed = false;
  for (const key of SSL_KEYS) {
    if (params.has(key)) {
      params.delete(key);
      changed = true;
    }
  }
  // Leave the string untouched when there's nothing to strip, so we never
  // re-encode an otherwise-valid string.
  if (!changed) return connectionString;
  const rest = params.toString();
  return rest ? `${base}?${rest}` : base;
}

/**
 * Translate a stored connection credential into a `pg` pool config. Accepts
 * either a libpq connection string or discrete host/port/database/user/password
 * fields; the connection string wins when both are present. SSL is always
 * governed by the SSL Mode field (see {@link stripSslParams}).
 */
export function buildPoolConfig(connection: unknown): PoolConfig {
  const f = (key: string): string | undefined => getConnectionField(connection, key);

  const sslMode = f('ssl') ?? 'require';
  const ssl: PoolConfig['ssl'] =
    sslMode === 'disable'
      ? false
      : sslMode === 'verify-full'
        ? { rejectUnauthorized: true, ...(f('sslCa') ? { ca: f('sslCa') } : {}) }
        : { rejectUnauthorized: false };

  const base: PoolConfig = {
    ssl,
    max: POOL_MAX_CLIENTS,
    idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DEFAULT_CONNECT_TIMEOUT_MS,
    statement_timeout: DEFAULT_STATEMENT_TIMEOUT_MS,
    query_timeout: DEFAULT_STATEMENT_TIMEOUT_MS,
    allowExitOnIdle: true,
  };

  const schema = f('schema');
  if (schema) {
    // search_path is set via libpq start-up options; validate as an identifier
    // first so it can't break out of the options string.
    base.options = `-c search_path=${quoteIdent(schema)}`;
  }

  const connectionString = f('connectionString');
  if (connectionString) {
    return { ...base, connectionString: stripSslParams(connectionString) };
  }

  const host = f('host');
  const database = f('database');
  if (!host || !database) {
    throw new Error(
      'PostgreSQL connection requires either a connection string or both a host and a database.',
    );
  }
  const portRaw = f('port');
  const port = portRaw ? Number.parseInt(portRaw, 10) : 5432;
  return {
    ...base,
    host,
    port,
    database,
    ...(f('user') ? { user: f('user') } : {}),
    ...(f('password') ? { password: f('password') } : {}),
  };
}

// ─── Pool cache + query execution ──────────────────────────────────────────────

const pools = new Map<string, pg.Pool>();

/** Above this many cached pools, sweep out fully-drained ones on next access. */
const POOL_CACHE_SWEEP_THRESHOLD = 32;

/**
 * Evict pools that have no open connections left (`totalCount === 0`, which
 * happens once `allowExitOnIdle` has drained them). This keeps the cache from
 * accumulating stale `Pool` objects forever — e.g. after a credential/password
 * rotation, the old key's pool drains and is reclaimed here. Pools with live
 * connections are never touched, so in-flight queries are unaffected.
 */
function sweepDrainedPools(except: string): void {
  for (const [key, pool] of pools) {
    if (key !== except && pool.totalCount === 0 && pool.waitingCount === 0) {
      pools.delete(key);
      void pool.end().catch(() => {
        // Best-effort cleanup; a drained pool failing to close is harmless.
      });
    }
  }
}

function poolFor(connection: unknown): pg.Pool {
  const config = buildPoolConfig(connection);
  // In-memory key (never logged). Includes credentials so distinct connections
  // never share a pool; the worker process is the only place this lives.
  const key = JSON.stringify(config);
  let pool = pools.get(key);
  if (!pool) {
    if (pools.size >= POOL_CACHE_SWEEP_THRESHOLD) sweepDrainedPools(key);
    pool = new Pool(config);
    // A pool-level error (e.g. a backend dropping an idle client) must not crash
    // the worker. Individual queries surface their own errors at the call site.
    pool.on('error', () => {
      // Swallow idle-client errors so a backend dropping a pooled connection
      // can't crash the worker; live queries surface their own errors.
    });
    pools.set(key, pool);
  }
  return pool;
}

/** Acquire a pooled client, run `fn`, and always release the client. */
export async function withClient<T>(
  connection: unknown,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await poolFor(connection).connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

/** Run a parameterized query against the connection's database. */
export async function runQuery<R extends QueryResultRow = Row>(
  connection: unknown,
  text: string,
  values: unknown[] = [],
): Promise<QueryResult<R>> {
  return withClient(connection, (client) => client.query<R>(text, values));
}

/** Wrap a `pg` driver error in a clean, credential-free message. */
export function toPgError(action: string, err: unknown): Error {
  const e = err as { message?: string; code?: string };
  const code = e?.code ? ` [${e.code}]` : '';
  return new Error(`PostgreSQL ${action} failed${code}: ${e?.message ?? String(err)}`);
}
