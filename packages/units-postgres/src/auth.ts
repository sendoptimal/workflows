import { z } from 'zod';
import { defineAuthScheme } from '@ncb/sdk';

/**
 * PostgreSQL connection credentials. Unlike the HTTP packs, this pack speaks the
 * Postgres wire protocol directly (via the `pg` driver in {@link ./client.ts}),
 * so the "credential" is everything needed to open a TCP connection: host, port,
 * database, user, password and TLS settings.
 *
 * Two ways to fill it in:
 *  - Paste a libpq **connection string** (`postgres://user:pass@host:5432/db`),
 *    which managed providers (Supabase, Neon, RDS, …) hand you directly; OR
 *  - Fill the discrete host/port/database/user/password fields.
 *
 * The connection string, when present, takes precedence over the discrete
 * fields. All field values are stored encrypted by the platform and surface to
 * units/triggers as `ctx.connection.fields.*`.
 *
 * Modelled as a `basic` auth scheme (username/password is its core), but the
 * `type` is only a hint to the platform — the field set is whatever this zod
 * schema declares.
 */
export const postgresConnection = defineAuthScheme({
  key: 'postgres',
  displayName: 'PostgreSQL Database',
  type: 'basic',
  description:
    'Connect to a PostgreSQL database. Either paste a connection string ' +
    '(postgres://user:password@host:5432/dbname) or fill the host, database, ' +
    'user and password fields below. The credentials are stored encrypted.',
  fields: z.object({
    connectionString: z
      .string()
      .optional()
      .meta({
        title: 'Connection String',
        description:
          'Optional. A libpq URL like postgres://user:password@host:5432/dbname. ' +
          'If set, it overrides the individual fields below.',
        writeOnly: true,
      }),
    host: z
      .string()
      .optional()
      .meta({ title: 'Host', description: 'Database host, e.g. db.example.com.' }),
    port: z
      .string()
      .regex(/^\d{1,5}$/, 'Port must be a number')
      .default('5432')
      .meta({ title: 'Port', description: 'Database port (default 5432).' }),
    database: z
      .string()
      .optional()
      .meta({ title: 'Database', description: 'Name of the database to connect to.' }),
    user: z.string().optional().meta({ title: 'User', description: 'Database user / role.' }),
    password: z.string().optional().meta({
      title: 'Password',
      description: 'Password for the database user.',
      writeOnly: true,
    }),
    ssl: z
      .enum(['disable', 'require', 'verify-full'])
      .default('require')
      .meta({
        title: 'SSL Mode',
        description:
          'Controls TLS for this connection (authoritative — any sslmode in the ' +
          'connection string above is ignored). disable: no TLS. require: TLS without ' +
          'certificate verification (default, works with most managed providers). ' +
          'verify-full: TLS and verify the server certificate against the CA below.',
      }),
    sslCa: z.string().optional().meta({
      title: 'SSL CA Certificate',
      description: 'Optional PEM-encoded CA certificate, used only when SSL Mode is verify-full.',
      writeOnly: true,
    }),
    schema: z.string().optional().meta({
      title: 'Default Schema',
      description: 'Optional search_path schema for unqualified table names (default: public).',
    }),
  }),
});
