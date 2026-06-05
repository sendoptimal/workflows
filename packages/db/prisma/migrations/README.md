# Hand-written SQL migrations

Prisma 7's migration engine accepts custom `.sql` files alongside its
generated ones. This folder is committed to git; `prisma migrate dev` runs
them in lexical order.

**Order of operations the first time you spin up a fresh database:**

1. Run `pnpm db:migrate -- --name init` (from `packages/db`) once. This
   creates Prisma's baseline migration containing every `CREATE TABLE` from
   `prisma/schema.prisma` + `prisma/models/*.prisma`.
2. The pre-existing `00000000000001_ncb_rls_partitioning/migration.sql`
   then runs (lex-ordered AFTER the baseline) and applies:
   - row-level security on every tenant-scoped table,
   - `run_events` daily partitioning,
   - `audit_events` monthly partitioning + append-only grant revocation,
   - the `ncb_app` application role + `current_org_id()` / `current_project_id()`
     helpers,
   - the `set_tenant(p_org, p_project)` function used by
     `TenantPrismaService`.
3. Better Auth's Prisma adapter creates its own tables (`user`, `session`,
   `account`, `verification`, `organization`, `member`, `invitation`,
   `twoFactor`, `passkey`) the first time the auth server boots. Those
   tables are owned by Better Auth and we deliberately do NOT declare them
   in our schema. They are NOT RLS-protected — session lookups are
   intentionally cross-org.

**Roles used at runtime:**

| Role          | Used by                            | Notes                          |
| ------------- | ---------------------------------- | ------------------------------ |
| `ncb_migrate` | `prisma migrate`, seed             | `BYPASSRLS`, owns every table  |
| `ncb_app`     | `apps/api`, `apps/worker` clients  | RLS enforced, no DDL grants    |

`DATABASE_URL` in `.env` connects as `ncb_migrate` for migrations; the
runtime client connects as `ncb_app` (see `packages/db/src/client.ts`).
