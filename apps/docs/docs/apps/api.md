---
sidebar_position: 2
title: apps/api
---

# apps/api — Fastify REST

The single HTTP surface the web app talks to, plus the public webhook ingress. **Internal only** for user-facing routes — there is no public developer API.

## Stack

- **Fastify 5.8** with `withTypeProvider<ZodTypeProvider>()`
- `fastify-type-provider-zod` 6 — route schemas are zod, OpenAPI is auto-generated
- `@fastify/swagger` + `@fastify/swagger-ui` — Swagger UI at `/docs`
- `@fastify/cors`, `@fastify/helmet`, `@fastify/rate-limit`, `@fastify/cookie`, `@fastify/sensible`
- `pino` 10 logging

## Layout

```
apps/api/src/
├── main.ts                       Fastify bootstrap (registers all plugins + routes)
├── plugins/
│   ├── auth.ts                   Better Auth mount + session preHandler
│   ├── engine.ts                 app.engine.enqueueRun (BullMQ producer)
│   └── units.ts                  app.units \u2014 UnitRegistry shared with the worker
├── routes/
│   ├── bootstrap.ts              POST /api/bootstrap         (first-run: org + project + envs)
│   ├── me.ts                     GET  /api/me, GET /api/projects/:projectId/me
│   ├── projects.ts               GET/POST /api/projects
│   ├── project-members.ts        member CRUD + project rename
│   ├── flows.ts                  flow CRUD + versions + deploy
│   ├── flow-runs.ts              POST /api/flows/:flowId/test-run        (whole flow, queued)
│   ├── flow-test-run-inline.ts   POST /api/flows/:flowId/test-run-inline (whole flow, in-process)
│   ├── flow-node-test.ts         POST /api/flows/:flowId/nodes/:nodeId/test-run  (single step)
│   ├── flow-test-samples.ts      per-user per-node sample cache (variable picker)
│   ├── connections.ts            connection CRUD + auth-scheme listing
│   ├── units.ts                  GET /api/units, GET /api/units/:packKey/:packVersion/:unitKey
│   ├── oauth.ts                  OAuth broker: /api/oauth/start, /oauth/callback/:packKey
│   └── hooks.ts                  POST /hooks/:publicId       (public webhook ingress)
├── services/
│   ├── connections.ts            upsertConnection / loadConnectionCredential (envelope-encrypted)
│   ├── webhook-lifecycle.ts      reconcileWebhookTriggers / teardownWebhookTriggers / verifyInboundWebhook
│   └── triggers.ts               pure tx-taking helpers (HMAC verify, dedupe, sample capture, deployment lookup)
└── lib/
    └── require-permission.ts     RBAC enforcement (throws ForbiddenError)
```

## Bootstrap

`main.ts` builds the app, registers Swagger UI, then `auth`/`engine`/`units` plugins, then the route plugins above, then `/healthz`.

## Plugins

### `plugins/auth.ts`

1. Mounts Better Auth at `/api/auth/*` (catch-all).
2. Adds a `preHandler` that resolves the session via `getAuth().api.getSession({ headers })`.
3. Decorates `req.requireSession()`.
4. If the session has `activeOrganizationId`, calls `enterTenant(orgId)` so downstream Prisma calls run with `app.org_id` set.

### `plugins/engine.ts`

Decorates `app.engine.enqueueRun(...)`:

- **`REDIS_URL` unset** → no-op producer that returns `{ runId: <synthetic>, enqueued: false }`. Lets the API boot without Redis.
- **`REDIS_URL` set** → real BullMQ `Queue('ncb.runs')`. Uses the run's `idempotencyKey` as the `jobId` so retries dedupe.

Job name on enqueue: `run.execute`.

### `plugins/units.ts`

Boots a `UnitRegistry` (same `bootRegistry()` the worker uses) and decorates `app.units`. The API needs the catalog and unit schemas for the builder UI; the per-node test-run endpoint also resolves units locally.

## Endpoints today

| Method   | Path                                        | Notes                                                                                   |
| -------- | ------------------------------------------- | --------------------------------------------------------------------------------------- |
| `GET`    | `/healthz`                                  | liveness                                                                                |
| `GET`    | `/docs`                                     | Swagger UI                                                                              |
| `*`      | `/api/auth/*`                               | Better Auth (sign-in, sign-up, passkeys, 2FA, OAuth)                                    |
| `POST`   | `/api/bootstrap`                            | idempotent first-run: ensures org + default project + test/live envs + admin membership |
| `GET`    | `/api/me`                                   | current user                                                                            |
| `GET`    | `/api/projects/:projectId/me`               | requires permission                                                                     |
| `GET`    | `/api/projects`                             | list projects in active org                                                             |
| `POST`   | `/api/projects`                             | create project (atomic: project + admin membership + test/live envs)                    |
| `GET`    | `/api/projects/:projectId/flows`            | list flows                                                                              |
| `POST`   | `/api/projects/:projectId/flows`            | create flow                                                                             |
| `GET`    | `/api/flows/:flowId`                        | flow detail incl. latest version graph                                                  |
| `POST`   | `/api/flows/:flowId/versions`               | save a new `FlowVersion` (with optional `publish` flag)                                 |
| `POST`   | `/api/flows/:flowId/deploy`                 | upsert `FlowDeployment` for `env=test\|live`                                            |
| `POST`   | `/api/flows/:flowId/test-run`               | enqueue full-flow test run (editor+ role, test-env deployment)                          |
| `POST`   | `/api/flows/:flowId/test-run-inline`        | in-process full-flow test (no queue, unsaved graph from body, 30s timeout)              |
| `POST`   | `/api/flows/:flowId/nodes/:nodeId/test-run` | in-process single-step test (no BullMQ)                                                 |
| `GET`    | `/api/flows/:flowId/test-samples/:nodeId`   | get cached sample                                                                       |
| `PUT`    | `/api/flows/:flowId/test-samples/:nodeId`   | cache sample                                                                            |
| `DELETE` | `/api/flows/:flowId/test-samples/:nodeId`   | drop sample                                                                             |
| `GET`    | `/api/connections`                          | list connections for org+project+env                                                    |
| `GET`    | `/api/connections/:id`                      | connection detail                                                                       |
| `POST`   | `/api/connections`                          | create non-OAuth connection (apikey/basic/hmac/sigv4)                                   |
| `DELETE` | `/api/connections/:id`                      | revoke connection                                                                       |
| `GET`    | `/api/connections/auth/:packKey`            | list auth schemes declared by pack                                                      |
| `GET`    | `/api/projects/:projectId/members`          | list project members                                                                    |
| `POST`   | `/api/projects/:projectId/members`          | add member by email (admin-only)                                                        |
| `PATCH`  | `/api/projects/:projectId/members/:userId`  | change member role                                                                      |
| `DELETE` | `/api/projects/:projectId/members/:userId`  | remove member                                                                           |
| `PATCH`  | `/api/projects/:projectId`                  | rename project (admin-only)                                                             |
| `GET`    | `/api/units`                                | catalog: every `(packKey, packVersion, unitKey)` in the registry                        |
| `GET`    | `/api/units/:packKey/:packVersion/:unitKey` | unit detail; schema leaves annotated with `x-ncb-expression`                            |
| `GET`    | `/api/oauth/start`                          | begin OAuth flow (state/PKCE)                                                           |
| `GET`    | `/oauth/callback/:packKey`                  | OAuth callback; exchanges code, writes via `connections` service                        |
| `POST`   | `/hooks/:publicId`                          | public webhook ingress (HMAC-verified, deduped, captured)                               |

## Worked example — create a project then a flow

```mermaid
sequenceDiagram
  participant Web
  participant API
  participant DB
  Web->>API: POST /api/bootstrap            (first sign-in)
  API->>DB: ensure org + project 'Default' + envs (test, live) + ProjectMember(role=admin)
  API-->>Web: { orgId, projectId }
  Web->>API: POST /api/projects { name: 'Marketing' }
  API->>DB: tx: project + ProjectMember(admin) + Environment(test) + Environment(live)
  API-->>Web: { id: 'p_...', name: 'Marketing' }
  Web->>API: POST /api/projects/p_.../flows { name: 'New issue \u2192 email' }
  API->>DB: insert Flow + initial FlowVersion (empty graph)
  API-->>Web: { id: 'f_...', latestVersion: { graph: {...} } }
```

## Worked example — save → deploy → test

```mermaid
sequenceDiagram
  participant Web
  participant API
  participant DB
  participant Q as ncb.runs
  Web->>API: POST /api/flows/f_.../versions { graph, publish: false }
  API->>DB: insert FlowVersion(seq=N)
  API-->>Web: { versionId, seq: N }
  Web->>API: POST /api/flows/f_.../deploy { env: 'test', versionId }
  API->>DB: upsert FlowDeployment(@@unique([flowId, env]))
  API-->>Web: { env:'test', versionId }
  Web->>API: POST /api/flows/f_.../test-run { triggerInput }
  API->>DB: resolveTestDeployment(flowId) \u2192 graph
  API->>Q: enqueue run.execute { runId, orgId, graph, triggerInput }
  API-->>Web: 202 { runId, enqueued: true }
```

## Single-step test (`POST /api/flows/:flowId/nodes/:nodeId/test-run`)

In-process, no BullMQ. Used by the builder's "Test step" panel. Resolves the unit via `app.units`, runs `executeStep` from `@ncb/engine`, returns:

```ts
{
  outcome:        'succeeded' | 'failed';
  resolvedInput:  unknown;            // post-interpolation, pre-validation
  output?:        unknown;
  error?:         { code: string; message: string; retryable: boolean };
  events:         RunEvent[];         // synthetic, not persisted
}
```

## OAuth broker (`routes/oauth.ts`)

Two routes implement the broker pattern so unit packs never see refresh tokens:

```mermaid
sequenceDiagram
  participant Web
  participant API
  participant Provider as e.g. Google
  participant DB
  Web->>API: GET /api/oauth/start?packKey=gmail
  API->>API: generate state + PKCE verifier; persist
  API-->>Web: 302 \u2192 Provider authorize URL
  Web->>Provider: authorize
  Provider-->>API: GET /oauth/callback/gmail?code=...&state=...
  API->>Provider: token exchange (PKCE)
  Provider-->>API: { access_token, refresh_token, expires_in }
  API->>DB: upsertConnection (KMS envelope-encrypted)
  API-->>Web: 302 \u2192 back to the builder
```

Provider definitions come from each pack via `defineOAuth2Provider(...)` (see [`@ncb/sdk`](../packages/sdk)). Refresh-on-401 is enforced by the [`oauth-refresh`](../contracts/overview) contract.

## Webhook ingress (`POST /hooks/:publicId`)

The most subtle route. Encapsulated in a child Fastify scope with a custom content-type parser that preserves raw bytes (`HookBody = { raw: Buffer; json: unknown }`) so the HMAC can be verified over the exact wire payload.

```mermaid
sequenceDiagram
  participant Ext as External system
  participant API as apps/api
  participant DB as Postgres
  participant Q as Valkey (ncb.runs)

  Ext->>API: POST /hooks/:publicId<br/>X-NCB-Signature, Idempotency-Key
  API->>DB: getWebhookTriggerByPublicId  (tenant-less)
  API->>API: verifyWebhookSignature (hex, timingSafeEqual)
  API->>DB: enterTenant(orgId) + withTenantTx
  API->>DB: claimDedupeKey(idempotencyKey)
  Note right of DB: P2002 → return {duplicate:true}
  API->>DB: captureTriggerSample (cap=10, evict oldest)
  API->>DB: resolveLiveDeployment(flowId, env=live) → FlowVersion
  API->>API: FlowGraphSchema.safeParse(graph)
  API->>Q: app.engine.enqueueRun({runId, orgId, graph, triggerInput})
  API-->>Ext: 202 { runId, enqueued }
```

Notes:

- `publicId` is the credential — bootstrap lookup uses `getPrismaClient()` directly, tenant-less by design.
- `SAMPLE_CAP = 10` for `trigger_samples` (oldest evicted on overflow).
- `verifyWebhookSignature` uses HMAC-SHA256, lowercase hex, `crypto.timingSafeEqual`.

## Connections service (`services/connections.ts`)

Encrypted credential read/write path. Used by `oauth.ts` (write) and the engine bridge (read at step execution).

- `upsertConnection(input)` — bumps a `ConnectionVersion` row each write; the current version pointer moves atomically.
- `loadConnectionCredential(connectionId)` — KMS envelope-decrypt, returns the in-memory `{ access_token, refresh_token, expires_at, ... }`. The plaintext never touches the DB.

## Webhook lifecycle service (`services/webhook-lifecycle.ts`)

Provider-agnostic orchestration of external webhook registration/teardown:

- **`reconcileWebhookTriggers(flowId, env)`** — on deploy: calls the pack's `register()` hook (which tells the external service to POST to our ingress URL). Encrypts & persists the returned `externalId`/signing key so unregister can find it later.
- **`teardownWebhookTriggers(flowId, env)`** — on undeploy: calls `unregister()` to delete the webhook at the provider.
- **`verifyInboundWebhook(trigger, raw, headers)`** — at ingress: calls the pack's `verify()` with the decrypted signing key. Packs that declare no verify function are accepted unconditionally.

External HTTP calls happen **outside** the DB transaction to avoid holding locks during network I/O.

## Inline test-run (`POST /api/flows/:flowId/test-run-inline`)

Runs an **entire flow graph in-process** via the engine's `runFlow` — no queue, no DB writes, no deployment required. The graph comes from the request body so the builder can test unsaved edits. Events accumulate in `InMemoryEventStore`, folded into `{ run, steps }` at the end. 30-second timeout. Connection-backed steps resolve credentials live.

## Test-run endpoint (`POST /api/flows/:flowId/test-run`)

Resolves the **test-env** deployment for the flow, validates editor+ role on the project, and enqueues. Lets users trigger a run from the builder UI without configuring a real trigger.

## Webhook ingress (`POST /hooks/:publicId`)

The most subtle route. Encapsulated in a child Fastify scope with a custom content-type parser that preserves raw bytes (`HookBody = { raw: Buffer; json: unknown }`) so the HMAC can be verified over the exact wire payload.

```mermaid
sequenceDiagram
  participant Ext as External system
  participant API as apps/api
  participant DB as Postgres
  participant Q as Valkey (ncb.runs)

  Ext->>API: POST /hooks/:publicId<br/>X-NCB-Signature, Idempotency-Key
  API->>DB: getWebhookTriggerByPublicId  (tenant-less)
  API->>API: verifyWebhookSignature (hex, timingSafeEqual)
  API->>DB: enterTenant(orgId) + withTenantTx
  API->>DB: claimDedupeKey(idempotencyKey)
  Note right of DB: P2002 → return {duplicate:true}
  API->>DB: captureTriggerSample (cap=10, evict oldest)
  API->>DB: resolveLiveDeployment(flowId, env=live) → FlowVersion
  API->>API: FlowGraphSchema.safeParse(graph)
  API->>Q: app.engine.enqueueRun({runId, orgId, graph, triggerInput})
  API-->>Ext: 202 { runId, enqueued }
```

Notes:

- `publicId` is the credential — bootstrap lookup uses `getPrismaClient()` directly, tenant-less by design.
- `SAMPLE_CAP = 10` for `trigger_samples` (oldest evicted on overflow).
- `verifyWebhookSignature` uses HMAC-SHA256, lowercase hex, `crypto.timingSafeEqual`.

## Test-run endpoint (`POST /api/flows/:flowId/test-run`)

Resolves the **test-env** deployment for the flow, validates editor+ role on the project, and enqueues. Lets users trigger a run from the builder UI without configuring a real trigger.
