---
sidebar_position: 3
title: apps/worker
---

# apps/worker — BullMQ consumers

Long-running Node process. Discovers unit packs into a registry, consumes BullMQ jobs from two queues, and writes back via the engine's `EventStore`.

## Stack

- **BullMQ 5.78** + **ioredis 5**
- `@ncb/engine` — `runFlow`, `mountRunWorker`, `InMemoryEventStore`
- `@ncb/db` — `getPrismaClient`, `enterTenant`, `withTenantTx`
- `@ncb/sdk` — type contracts (units conform to these)

## Layout

```
apps/worker/src/
├── main.ts                                role dispatcher
├── lib/
│   ├── redis-connection.ts                parseRedisUrl(REDIS_URL)
│   ├── worker-role.ts                     readWorkerRole() → 'runs' | 'triggers' | 'poller' | 'refresher' | 'all'
│   ├── connection-credential.ts            loadConnectionCredential (decrypt blob)
│   ├── connection-loader.ts                createConnectionLoader (Prisma + envelope decrypt + auto-refresh)
│   ├── redis-kv.ts                        createRedisKv — namespaced KvStore backed by Redis
│   └── token-refresh.ts                   refreshOAuth2Token (grant_type=refresh_token)
├── roles/
│   ├── runs.ts                            mounts run worker + InMemoryEventStore
│   ├── triggers.ts                        mounts trigger worker + syncSchedulers
│   ├── poller.ts                          mounts poll worker (ncb.polls queue)
│   └── refresher.ts                       proactive OAuth token refresh (15 min interval)
├── engine/
│   ├── index.ts
│   └── registry-resolver.ts               UnitRegistry → engine UnitResolver
├── registry/
│   ├── index.ts
│   ├── boot.ts                            bootRegistry()
│   ├── discover.ts                        workspace pack scanner
│   └── registry.ts                        Map<packKey, Map<version, PackEntry>>
└── triggers/
    ├── index.ts                           processTriggerJob, mountTriggerWorker, syncSchedulers
    ├── poll-processor.ts                  processPollJob (full poll lifecycle)
    └── prisma-store.ts                    prismaTriggerStore() — tenant-less trigger reader
```

## Bootstrap (`main.ts`)

The worker is **role-dispatched**. `NCB_WORKER_ROLE` selects which queues this process owns; `REDIS_URL` is **required** (no more silent no-op).

```ts
const role = readWorkerRole(); // 'runs' | 'triggers' | 'poller' | 'refresher' | 'all' (default 'all')
const connection = parseRedisUrl(process.env.REDIS_URL!);
const { registry } = await bootRegistry();

const handles: ShutdownHandle[] = [];
if (role === 'runs' || role === 'all') handles.push(await startRunsRole({ connection, registry }));
if (role === 'triggers' || role === 'all') handles.push(await startTriggersRole({ connection }));
if (role === 'poller' || role === 'all')
  handles.push(await startPollerRole({ connection, registry }));
if (role === 'refresher' || role === 'all') handles.push(await startRefresherRole({ connection }));

onSigterm(async () => {
  for (const h of handles.reverse()) await h.close();
});
```

### Deployment shapes

| Deployment     | Roles                                                       | Why                                                                        |
| -------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------- |
| Single process | `NCB_WORKER_ROLE=all` (default)                             | Local dev, tiny installs.                                                  |
| Split fleets   | Separate ASGs for `runs`, `triggers`, `poller`, `refresher` | Scale heavy CPU/IO (runs) independently from schedulers and token refresh. |
| Scheduler-off  | `NCB_ENABLE_SCHEDULER=false` on the triggers role           | Useful during migrations or CI test runs.                                  |

### REDIS_URL parsing

`parseRedisUrl` returns `RedisOptions { host, port, password, username, db, maxRetriesPerRequest: null }`. Passing the URL string to BullMQ's `ConnectionOptions` doesn't work — BullMQ pulls its own `ioredis@5.10.1` which is nominally incompatible with our `5.11.0`. Parsing once avoids two `ioredis` constructors fighting.

Graceful shutdown closes handles in reverse registration order (triggers → runs).

## Queues

| Queue          | Producer                                                                 | Consumer             | Job name       |
| -------------- | ------------------------------------------------------------------------ | -------------------- | -------------- |
| `ncb.runs`     | API `engine.enqueueRun` and scheduler fires                              | `mountRunWorker`     | `run.execute`  |
| `ncb.triggers` | `syncSchedulers` (`upsertJobScheduler('trigger:<id>')`)                  | `mountTriggerWorker` | `trigger.fire` |
| `ncb.polls`    | `syncSchedulers` (polling triggers with `every: pollIntervalSec * 1000`) | `mountPollWorker`    | `poll.execute` |

## Unit pack registry

The worker's job is to know how to execute every unit a flow might reference. It does this by **discovering** workspace packages and loading their default-exported `defineUnitPack(...)`.

### Discovery (`registry/discover.ts`)

1. Walk the workspace from `NCB_WORKSPACE_ROOT` (or auto-derived from `import.meta.url`).
2. Read each `package.json`. Keep packages whose `keywords` include **`ncb-unit-pack`**.
3. Resolve the module target via `exports['.'].import` → `module` → `main`.
4. Dynamic-import the module. Pick the pack via `module.default` first, else scan named exports with `isUnitPackDefinition(x)`.

### Registry (`registry/registry.ts`)

Two-level map: `packKey → packVersion → PackEntry`.

```ts
registry.getUnit(packKey, packVersion, unitKey, unitVersion?)
// → { run, inputs, outputs, ... } or null
```

For `defineVersionedUnit` units, `unitVersion` selects an implementation; for `defineUnit`, it's ignored.

### Engine bridge (`engine/registry-resolver.ts`)

`makeRegistryResolver(registry)` adapts the registry into the engine's `UnitResolver` interface so the walker can look units up during execution.

## Triggers

### Scheduler (`syncSchedulers`)

Idempotent at boot. For every schedule/polling trigger in the DB, calls:

```ts
queue.upsertJobScheduler(
  `trigger:${triggerId}`,
  // schedule:  { pattern: cronExpression, tz }
  // polling:   { every: pollIntervalSec * 1000 }
  { name: 'trigger.fire', data: { triggerId } },
);
```

### Trigger worker (`mountTriggerWorker`)

Calls a pure function `processTriggerJob(data, deps) → TriggerOutcome` (discriminated union, fully unit-testable). Schedule fires enqueue `{ name: 'run.execute' }` on `ncb.runs` with a random `runId` as `jobId`.

### Poll processor (`triggers/poll-processor.ts`)

Full polling lifecycle, executed by the `poller` role:

1. Load trigger definition from registry (by `packKey + version + triggerKey`).
2. Decrypt connection credential via `ConnectionLoader` (auto-refreshes if token expires within 5 min).
3. Read cursor from `TriggerCursor` (1:1 per trigger).
4. Call `trigger.poll({ connection, cursor, fetch })` — returns `{ items, nextCursor }`.
5. For each item: extract `dedupeKey(item)` → check `TriggerDedupe` → skip if seen.
6. Insert dedupe rows + enqueue `ncb.runs` jobs for new items.
7. Upsert `TriggerCursor` with `nextCursor`.
8. Prune `TriggerDedupe` rows older than 30 days.

### Refresher role (`roles/refresher.ts`)

Proactive OAuth token refresh. Runs on a **15-minute interval** (single replica sufficient):

1. Scan `Connection` rows where `authType = 'oauth2'` AND `status = 'active'` AND token expires within 60 min.
2. Call `refreshOAuth2Token` (pure `grant_type=refresh_token` request to the provider).
3. Persist new tokens via `upsertConnection` pattern.
4. On revocation/failure: mark connection `status = 'expired'`.

Lives in-worker (not in the API) to avoid cross-app imports and because it's background work.

### Connection loader (`lib/connection-loader.ts`)

`createConnectionLoader(config): ConnectionLoader` — Prisma + `@ncb/crypto` envelope decryption. On OAuth2 connections: if the access token expires within 5 min, transparently calls `refreshOAuth2Token`, persists new tokens, and returns the fresh credential. Reads `NCB_KEK` env.

### Redis KV (`lib/redis-kv.ts`)

`createRedisKv(connection): { createKv, close }` — namespaced Redis-backed `KvStore`. Key namespace: `ncbkv:org:<orgId>:flow:<flowId>:<key>` (falls back to `run:<runId>` when no `flowId`). Values JSON-encoded. Optional TTL via Redis `EX`.

### `prismaTriggerStore()`

Reads triggers tenant-lessly (system process; the scheduler is not user-facing).

## EventStore status

The runs role still defaults to `InMemoryEventStore` — the Postgres-backed adapter that persists into `run_events` lands in a later slice. Run crash recovery and replay aren't durable across worker restarts yet.
