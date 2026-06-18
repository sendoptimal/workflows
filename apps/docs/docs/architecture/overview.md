---
sidebar_position: 1
title: Overview
---

# Architecture overview

NCB is a TypeScript monorepo. Three deployable apps surround a set of library packages, with Postgres as the system of record and Valkey + BullMQ as the work queue.

```mermaid
flowchart LR
  Browser([Browser]) --> Web[apps/web<br/>Next.js builder UI]
  Ext1([External webhook]) -- POST /hooks/:publicId --> API
  Web -- typed REST --> API[apps/api<br/>Fastify + zod]
  API -- Prisma + RLS --> PG[(Postgres 17)]
  API -- BullMQ enqueue --> Q[(Valkey 8<br/>ncb.runs)]
  TQ[(Valkey 8<br/>ncb.triggers)] --> Worker
  Q --> Worker[apps/worker<br/>run + trigger consumers]
  Worker -- engine.runFlow --> Engine[(packages/engine<br/>walker + executor)]
  Worker -- syncSchedulers --> TQ
  Engine -- append events --> PG
  Engine -- ctx.fetch --> Ext[(External APIs)]
  API -- /api/auth/* --> Auth[packages/auth<br/>Better Auth]
  Auth --> PG
```

## Locked invariants

These are decided. Changing one requires an RFC.

- **No public API, no developer SDK, no service accounts.** External HTTP surfaces are limited to (a) Better Auth's `/api/auth/*`, (b) per-flow webhook triggers at `/hooks/:triggerId`, (c) public survey render/submit at `/surveys/:id`.
- **Multi-tenant from day one.** Postgres Row-Level Security on every table.
- **Versioned everything.** Flows, unit packs, SDK. Old flows keep running when a new unit version ships.
- **Event-sourced runs.** `run_events` is the source of truth; `run_steps` is a projection. Worker crash mid-flow → rebuild from events. Replay = re-fold events. Suspended runs (`ctx.sleep`, `ctx.waitFor`) release the worker.
- **Units, not "pieces" or "nodes"**, in code and docs.

## Stack at a glance

| Layer       | Choice                                                                     |
| ----------- | -------------------------------------------------------------------------- |
| Language    | Node ≥22.13, TypeScript 6 strict                                           |
| Monorepo    | pnpm 10 + Turbo 2.9                                                        |
| Web         | Next.js 16, React 19, Tailwind 4, `@xyflow/react`, TanStack Query, Zustand |
| API         | Fastify 5 + `fastify-type-provider-zod` + auto OpenAPI                     |
| Worker      | BullMQ 5 + ioredis                                                         |
| ORM         | Prisma 7.8 (multi-file schema, `prisma-client` generator)                  |
| Queue/cache | Valkey 8 (BullMQ)                                                          |
| Sandbox     | `isolated-vm` per step                                                     |
| Auth        | Better Auth 1.6 (Organization + Passkeys + 2FA + OAuth)                    |
| Deploy      | AWS ECS Fargate (no Vercel); Terraform IaC                                 |

## Implementation status (as of writing)

Phase 2 + Phase 3 + Phase 4 work has landed. Wired today:

- **API** — Fastify + Better Auth + Swagger UI + `engine`/`units` plugins. Full surface: bootstrap, projects, flows (CRUD + versions + deploy), test-run (queued + inline), single-step test, test-samples, connections (CRUD + auth-scheme listing), project members (CRUD + rename), units catalog, OAuth broker, webhook ingress, webhook lifecycle service (`reconcileWebhookTriggers`/`teardownWebhookTriggers`/`verifyInboundWebhook`). See [apps/api](../apps/api).
- **Web** — full builder UI: sign-in/up, dashboard, flow editor (`FlowRail` + `UnitPickerDialog` + `StepInspectorDrawer` + `SchemaForm` + `ExpressionInput`/`VariablePicker` + `BranchConditionEditor` + `ConnectionPicker` + `RunResultsPanel`), connections page, project settings page, `AppSidebar`/`ProjectSwitcher`/`UserMenu`. Inline full-flow test via `test-run-inline`. See [apps/web](../apps/web).
- **Worker** — role-based dispatch via `NCB_WORKER_ROLE=runs|triggers|poller|refresher|all`. Runs role with `ConnectionLoader` + Redis KV. Poller role executes full poll lifecycle (load trigger → decrypt connection → call poll() → dedupe → enqueue runs → persist cursor). Refresher role proactively refreshes OAuth tokens. See [apps/worker](../apps/worker).
- **Engine** — graph walker with **branching** (`first_match`/`all_match` execution types, 12 condition operators), per-node retries, expression interpolation, `ConnectionLoader` + `KvStore` injection, `InMemoryEventStore`, `fold(events) → {run, steps}`, `executeStep` split. BullMQ adapter on queue `ncb.runs`.
- **DB** models: full app schema including `TriggerCursor` (polling state), expanded `Trigger` (`externalId`, `connectionId`, `dedupePath`), plus Better Auth tables in `auth.prisma`, `FlowTestSample`, `Connection`/`ConnectionVersion`/`OAuthClient`, `WebhookSubscription`/`WebhookDelivery`.
- **SDK** — five factories (`defineUnit`, `defineVersionedUnit`, `defineTrigger`, `defineUnitPack`, `defineOAuth2Provider`) + `defineAuthScheme`. Trigger types now include full webhook lifecycle hooks (`register`/`unregister`/`verify`/`fetchSamples`) and polling (`poll` + `dedupeKey`).
- **Unit packs** — 8 shipped: `http`, `transform`, `control`, `google-sheets`, `google-forms`, `hubspot`, `pipedrive`, `calendly`. See [packages/unit-packs](../packages/unit-packs).
- **Contracts** — 36 tests, **all passing**, 0 `it.todo`s.

Still stubbed (impl deferred):

- `ctx.fetch`, `ctx.waitFor`, `ctx.sleep` (engine MVP — `kv` is now wired via Redis).
- Postgres-backed `EventStore` (worker uses `InMemoryEventStore`).
- `isolated-vm` sandbox per step.
- `@xyflow/react` canvas (editor uses a linear rail + branch condition editor today).
