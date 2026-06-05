---
sidebar_position: 4
title: Multi-tenancy
---

# Multi-tenancy

Every customer is an **organisation** (Better Auth Organization plugin). Multi-tenancy is enforced at three layers, in order of trust:

1. **Postgres Row-Level Security (RLS).** Source of truth. Every tenant-scoped table has an `org_id` column and a policy that filters rows by `current_setting('app.org_id')`.
2. **TenantPrismaService.** `packages/db` exposes `withTenantTx(orgId, fn)` that opens a transaction, sets the GUC, and runs the callback. Anything that opens a tenant-scoped connection without the GUC will fail RLS.
3. **Fastify auth hook.** On every request, the API resolves the Better Auth session, reads `session.activeOrganizationId`, and calls `enterTenant`. Defense in depth — even a missing RLS policy can't leak data because the API hook is also enforcing scope.

```mermaid
sequenceDiagram
  participant Web
  participant API as apps/api
  participant Auth as packages/auth
  participant DB as Postgres (RLS)

  Web->>API: GET /api/projects/:id/me  (cookie)
  API->>Auth: resolveSession(cookie)
  Auth-->>API: { userId, activeOrganizationId }
  API->>API: enterTenant(orgId)
  API->>DB: withTenantTx(orgId, prisma => ...)
  DB->>DB: SET LOCAL app.org_id = orgId
  DB-->>API: only this org's rows
  API-->>Web: 200
```

## What is NOT tenant-scoped

- Better Auth's own tables (`user`, `session`, `account`, etc.) — Better Auth manages these; we do not model them in our Prisma schema.
- Global lookup tables, if any.

## First org / first user

`pnpm db:seed` creates one organisation and one owner user for local dev. There is no "super admin" tenant; the seed user is just an org owner.

## Worked example — same query, two tenants

Suppose **Org A** has 3 flows and **Org B** has 7. The same Prisma call returns different rows depending on which tenant scope is active:

```ts
// inside the auth preHandler we already called enterTenant(orgA)
await withTenantTx(orgA, async (tx) => {
  const flows = await tx.flow.findMany();
  // flows.length === 3  — RLS filtered out Org B's rows
});

await withTenantTx(orgB, async (tx) => {
  const flows = await tx.flow.findMany();
  // flows.length === 7
});
```

What Postgres actually executes for the first call:

```sql
BEGIN;
SET LOCAL app.org_id = '<orgA-uuid>';

SELECT id, name, ... FROM "Flow";       -- the policy rewrites this:
-- ↳ effectively:
-- SELECT ... FROM "Flow" WHERE org_id = current_setting('app.org_id')::uuid;

COMMIT;
```

## What happens when the GUC is missing

Forgetting `withTenantTx` is **fail-closed**:

```ts
const prisma = getPrismaClient();
const flows = await prisma.flow.findMany();
// flows.length === 0  ← RLS evaluates current_setting('app.org_id') = NULL,
//                       no row matches, no error thrown
```

Empty result, not an exception — this is by design. The two exceptions where bare `getPrismaClient()` is the *correct* pattern:

- **Webhook trigger bootstrap** (`POST /hooks/:publicId`) — `publicId` is itself the credential; the lookup must happen before tenant context exists, then `enterTenant` is called.
- **Scheduler boot** (`syncSchedulers` in the worker) — system-level reader, no user session.

## Contract test that locks this in

[`rls.spec.ts`](../contracts/overview) iterates every tenant-scoped table and asserts: (a) it has an RLS policy, (b) `SELECT` without `SET LOCAL app.org_id` returns zero rows.
