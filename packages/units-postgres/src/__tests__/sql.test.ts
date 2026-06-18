import { describe, expect, it } from 'vitest';
import {
  buildDelete,
  buildInsert,
  buildPoolConfig,
  buildSelect,
  buildUpdate,
  qualifyTable,
  quoteIdent,
  stripSslParams,
} from '../client.js';

describe('quoteIdent', () => {
  it('quotes a plain identifier', () => {
    expect(quoteIdent('users')).toBe('"users"');
  });

  it('rejects injection attempts', () => {
    expect(() => quoteIdent('users; drop table users')).toThrow();
    expect(() => quoteIdent('a"b')).toThrow(); // not a valid identifier shape
    expect(() => quoteIdent('')).toThrow();
  });

  it('qualifies a schema.table reference', () => {
    expect(qualifyTable('public.users')).toBe('"public"."users"');
    expect(qualifyTable('users')).toBe('"users"');
  });
});

describe('buildSelect', () => {
  it('builds a parameterized filter', () => {
    const q = buildSelect('users', { id: 5, name: 'a' }, { limit: 10 });
    expect(q.text).toBe('SELECT * FROM "users" WHERE "id" = $1 AND "name" = $2 LIMIT 10');
    expect(q.values).toEqual([5, 'a']);
  });

  it('renders NULL filters without a bind', () => {
    const q = buildSelect('users', { deleted_at: null });
    expect(q.text).toBe('SELECT * FROM "users" WHERE "deleted_at" IS NULL');
    expect(q.values).toEqual([]);
  });

  it('supports ordering', () => {
    const q = buildSelect('users', {}, { orderBy: 'created_at', orderDir: 'desc', limit: 1 });
    expect(q.text).toBe('SELECT * FROM "users" ORDER BY "created_at" DESC LIMIT 1');
  });
});

describe('buildInsert', () => {
  it('builds an INSERT … RETURNING *', () => {
    const q = buildInsert('users', { name: 'a', email: 'b' });
    expect(q.text).toBe('INSERT INTO "users" ("name", "email") VALUES ($1, $2) RETURNING *');
    expect(q.values).toEqual(['a', 'b']);
  });

  it('rejects an empty value set', () => {
    expect(() => buildInsert('users', {})).toThrow();
  });
});

describe('buildUpdate', () => {
  it('offsets WHERE params after SET params', () => {
    const q = buildUpdate('users', { name: 'x' }, { id: 7 });
    expect(q.text).toBe('UPDATE "users" SET "name" = $1 WHERE "id" = $2 RETURNING *');
    expect(q.values).toEqual(['x', 7]);
  });

  it('refuses to update every row', () => {
    expect(() => buildUpdate('users', { name: 'x' }, {})).toThrow(/non-empty WHERE/);
  });
});

describe('buildDelete', () => {
  it('builds a DELETE … RETURNING *', () => {
    const q = buildDelete('users', { id: 1 });
    expect(q.text).toBe('DELETE FROM "users" WHERE "id" = $1 RETURNING *');
    expect(q.values).toEqual([1]);
  });

  it('refuses to delete every row', () => {
    expect(() => buildDelete('users', {})).toThrow(/non-empty WHERE/);
  });
});

describe('buildPoolConfig', () => {
  const wrap = (fields: Record<string, unknown>) => ({ kind: 'basic', fields });

  it('prefers a connection string', () => {
    const cfg = buildPoolConfig(
      wrap({ connectionString: 'postgres://u:p@h:5432/db', host: 'ignored', database: 'ignored' }),
    );
    expect(cfg.connectionString).toBe('postgres://u:p@h:5432/db');
    expect(cfg.host).toBeUndefined();
  });

  it('builds from discrete fields with a default port', () => {
    const cfg = buildPoolConfig(wrap({ host: 'h', database: 'db', user: 'u', password: 'p' }));
    expect(cfg.host).toBe('h');
    expect(cfg.port).toBe(5432);
    expect(cfg.database).toBe('db');
  });

  it('maps SSL modes', () => {
    expect(buildPoolConfig(wrap({ connectionString: 'x', ssl: 'disable' })).ssl).toBe(false);
    expect(buildPoolConfig(wrap({ connectionString: 'x', ssl: 'require' })).ssl).toEqual({
      rejectUnauthorized: false,
    });
    expect(buildPoolConfig(wrap({ connectionString: 'x', ssl: 'verify-full' })).ssl).toEqual({
      rejectUnauthorized: true,
    });
  });

  it('requires host + database when no connection string', () => {
    expect(() => buildPoolConfig(wrap({ host: 'h' }))).toThrow();
    expect(() => buildPoolConfig(wrap({}))).toThrow();
  });

  it('enforces statement and connection timeouts', () => {
    const cfg = buildPoolConfig(wrap({ connectionString: 'x' }));
    expect(cfg.statement_timeout).toBeGreaterThan(0);
    expect(cfg.connectionTimeoutMillis).toBeGreaterThan(0);
  });

  it('keeps the SSL Mode authoritative over an sslmode in the connection string', () => {
    const cfg = buildPoolConfig(
      wrap({
        connectionString: 'postgres://u:p@h:5432/db?sslmode=no-verify&application_name=x',
        ssl: 'verify-full',
      }),
    );
    // Our verify-full ssl object survives; the string's sslmode was stripped.
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(String(cfg.connectionString)).not.toContain('sslmode');
    expect(String(cfg.connectionString)).toContain('application_name=x');
  });
});

describe('stripSslParams', () => {
  it('removes ssl query params but preserves the rest', () => {
    expect(stripSslParams('postgres://u:p@h:5432/db?sslmode=require')).toBe(
      'postgres://u:p@h:5432/db',
    );
    expect(stripSslParams('postgres://u:p@h/db?sslmode=require&x=1')).toBe(
      'postgres://u:p@h/db?x=1',
    );
  });

  it('leaves a string without ssl params byte-for-byte unchanged', () => {
    const s = 'postgres://u:p@h:5432/db?application_name=My%20App';
    expect(stripSslParams(s)).toBe(s);
    expect(stripSslParams('postgres://u:p@h:5432/db')).toBe('postgres://u:p@h:5432/db');
  });

  it('strips ssl tokens from a key=value DSN', () => {
    expect(stripSslParams('host=h dbname=db sslmode=require')).toBe('host=h dbname=db');
  });

  it('does not corrupt a password containing special characters', () => {
    const s = 'postgres://u:p%40ss%3Aword@h:5432/db?sslmode=require';
    expect(stripSslParams(s)).toBe('postgres://u:p%40ss%3Aword@h:5432/db');
  });
});
