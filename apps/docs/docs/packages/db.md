---
sidebar_position: 6
title: '@ncb/db'
---

# @ncb/db

Prisma schema, generated client, migrations, and the tenant-scoped Prisma access helpers.

## Prisma 7.8 specifics

Prisma 7 changed several defaults; this repo follows the new shape:

- **No `url = env(...)` in `schema.prisma`.** The connection URL only lives in `prisma.config.ts`. `PrismaClient` is constructed with `adapter` or `accelerateUrl`.
- **New generator**: `provider = "prisma-client"` (not `-js`), `output` is **required**. Generated client imports from `./generated/client`.
- **Multi-file schemas (stable)**. `prisma.config.ts` has `schema: 'prisma'`. The main `prisma/schema.prisma` holds only generator + datasource; models live in `prisma/models/*.prisma`.
- **`prisma.config.ts`** reads `process.env.DATABASE_URL ?? ''` (not the `env()` helper) so `prisma validate`/`generate` work without a live DB.

## Layout

```
packages/db/
├── prisma.config.ts            schema: 'prisma'
├── prisma/
│   ├── schema.prisma           generator + datasource only
│   └── models/                 one file per logical area
│       ├── audit_event.prisma     → AuditEvent
│   │   ├── auth.prisma            → Better Auth tables (User, Session, Account, Verification, Organization, Member, Invitation, Passkey, TwoFactor)
│   │   ├── connection.prisma      → Connection, ConnectionVersion, OAuthClient
│   │   ├── environment.prisma     → Environment
│   │   ├── flow.prisma            → Flow
│   │   ├── flow_test_sample.prisma → FlowTestSample (per-user per-node cache)
│       ├── flow_version.prisma    → FlowVersion, FlowDeployment
│       ├── project.prisma         → Project, ProjectMember
│       ├── run.prisma             → Run, RunStep, RunWait, RunLog
│       ├── run_event.prisma       → RunEvent
│       ├── trigger.prisma         → Trigger, TriggerSample, TriggerDedupe, TriggerCursor
│       ├── usage_event.prisma     → UsageEvent
│       └── webhook.prisma         → WebhookSubscription, WebhookDelivery
└── src/
    ├── index.ts                getPrismaClient(), withTenantTx(), enterTenant()
    └── generated/client/       prisma-client output (gitignored)
```

## Notable model shapes

| Model                                 | Key fields                                                                                                                                                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Trigger`                             | `id`, `flowId`, `type` (`webhook`/`schedule`/`polling`), `publicId` (webhook credential), `hmacSecret`, `cronExpression`, `timezone`, `pollIntervalSec`, `externalId` (provider-side webhook ID), `externalUri`, `packVersion`, `connectionId`, `dedupePath` |
| `TriggerSample`                       | rolling sample buffer; capped at 10 per trigger (oldest evicted)                                                                                                                                                                                             |
| `TriggerDedupe`                       | `(triggerId, idempotencyKey)` unique constraint — claim or duplicate                                                                                                                                                                                         |
| `TriggerCursor`                       | 1:1 per trigger; stores last cursor value for polling triggers                                                                                                                                                                                               |
| `FlowVersion`                         | one row per saved version of a flow                                                                                                                                                                                                                          |
| `FlowDeployment`                      | `@@unique([flowId, env])` — points to a `flowVersionId`; query via `flowId_env` composite                                                                                                                                                                    |
| `Run`, `RunStep`, `RunWait`, `RunLog` | live run state                                                                                                                                                                                                                                               |
| `RunEvent`                            | append-only event log (the source of truth)                                                                                                                                                                                                                  |

## Tenant access pattern

`withTenantTx(orgId, fn)` opens a transaction, sets `app.org_id` via `SET LOCAL`, and runs the callback. **Always use this** for any tenant-scoped read or write — bare `prisma.foo.findMany()` will be filtered to zero rows by RLS.

```ts
await withTenantTx(orgId, async (tx) => {
  const projects = await tx.project.findMany();
  return projects;
});
```

`enterTenant(orgId)` is the Fastify-side helper that the auth plugin uses to bind the tenant once per request.

The webhook ingress (`POST /hooks/:publicId`) uses `getPrismaClient()` **tenant-less** for the bootstrap trigger lookup — `publicId` is the credential — then calls `enterTenant` once `orgId` is known.

## Migrations

```bash
pnpm --filter @ncb/db prisma migrate dev --name <slug>
pnpm --filter @ncb/db prisma migrate deploy   # CI / prod
```

The `migration-expand-contract` contract spec enforces zero-downtime patterns (expand → backfill → contract).

## Auth tables

Better Auth's tables (`User`, `Session`, `Account`, `Verification`, `Organization`, `Member`, `Invitation`, `Passkey`, `TwoFactor`) are declared in `prisma/models/auth.prisma` so Prisma migrations stay the single source of truth. Better Auth itself reads/writes them through its Prisma adapter at runtime.

Application code should not touch these tables directly — go through `getAuth().api.*` so plugin hooks fire.

## Why a dedicated `FlowTestSample` table

The builder's "Test step" panel caches the inputs the user last tested each node with, scoped by user. `(orgId, userId, flowId, nodeId)` unique. Distinct from `TriggerSample`, which is system-captured webhook payloads (cap-10 ring buffer per trigger).
