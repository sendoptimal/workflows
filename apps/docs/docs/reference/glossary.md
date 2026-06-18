---
sidebar_position: 1
title: Glossary
---

# Glossary

| Term                   | Meaning                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | --------------------------------------------------------------------- |
| **Unit**               | One executable node in a flow. Has typed `inputs`/`outputs` schemas and a `run(ctx)` handler. Authored via `defineUnit` or `defineVersionedUnit`. The PRD calls these "nodes". |
| **Unit pack**          | An npm-style package bundling related units + triggers. Marked with the `ncb-unit-pack` keyword in its `package.json`.                                                         |
| **Trigger**            | Flow entry point. Type is `webhook`, `schedule`, `manual`, or `polling`.                                                                                                       |
| **Flow**               | A versioned directed graph of nodes. A new edit creates a new version; in-flight runs use the version they started under.                                                      |
| **Run**                | One execution of a flow. Identified by `runId`.                                                                                                                                |
| **Step**               | One attempt at executing one node within a run. Has `stepId` and `attempt`.                                                                                                    |
| **Event**              | An immutable row in `run_events` describing a state transition (`StepStarted`, `StepSucceeded`, …).                                                                            |
| **Projection**         | A derived table (e.g. `run_steps`) computed by folding events. Rebuildable.                                                                                                    |
| **`RunContext`**       | The object the engine injects into `unit.run(...)`. Carries inputs + identity + capabilities (`fetch`, `kv`, `logger`, suspenders).                                            |
| **Suspender**          | `ctx.sleep(duration)` and `ctx.waitFor(event)`. Emits a `Suspended` event that releases the worker; the run resumes later.                                                     |
| **Idempotency key**    | Deterministic SHA-256 over `runId + nodeId + attempt + inputs hash`. Used to guard external side effects on retries.                                                           |
| **Pack key**           | Globally unique lowercase identifier for a pack (e.g. `utils`, `gmail`).                                                                                                       |
| **Unit key**           | Pack-scoped lowercase identifier for a unit (e.g. `uuid`, `send_email`).                                                                                                       |
| **Registry**           | The worker-side `UnitRegistry` keyed by `(packKey, packVersion, unitKey, unitVersion?)`.                                                                                       |
| **Resolver**           | `UnitResolver` is the engine's abstraction over registry lookup; the worker plugs the registry into it.                                                                        |
| **Org / Organisation** | A tenant. Every tenant-scoped row has an `org_id`. Modelled via Better Auth's Organization plugin.                                                                             |
| **RLS**                | Postgres Row-Level Security. The hard tenant boundary; every tenant-scoped table has a policy filtering on `current_setting('app.org_id')`.                                    |
| **PII tag**            | A canonical marker string produced by `pii('email'                                                                                                                             | 'phone' | ...)`. The engine redacts marked fields from logs and event payloads. |
| **SSRF guard**         | The IP/hostname filter inside `ctx.fetch` that blocks AWS metadata, link-local, RFC1918, loopback, and IPv6 equivalents.                                                       |
| **Contract spec**      | A test in `contracts/` that encodes a cross-cutting invariant. Mandatory CI gate.                                                                                              |

## Quick reference — identifier vs concept

| You'll see in code | Meaning                                                               |
| ------------------ | --------------------------------------------------------------------- |
| `runId`            | UUID of one run                                                       |
| `nodeId`           | Stable id of a unit instance inside one flow graph                    |
| `stepId`           | Per-attempt id (`<nodeId>:<attempt>`)                                 |
| `packKey`          | Globally unique pack name (e.g. `'utils'`)                            |
| `packVersion`      | Semver of the installed pack (e.g. `'0.1.0'`)                         |
| `unitKey`          | Pack-scoped unit name (e.g. `'uuid'`)                                 |
| `unitVersion`      | Integer for `defineVersionedUnit`; absent for `defineUnit`            |
| `publicId`         | UUID surfaced as the webhook URL path segment — itself the credential |
| `idempotencyKey`   | SHA-256(`runId + nodeId + attempt + inputs hash`)                     |
| `flow.version`     | Monotonic integer per flow; edits create a new version                |
| `org_id`           | UUID of a tenant. Present on every tenant-scoped row.                 |

## Mini cheat sheet

```ts
// 1. Define a unit
defineUnit({ key, version, inputs, outputs, run })
// 2. Ship many
defineVersionedUnit({ key, defaultVersion, versions: { 1:..., 2:... } })
// 3. Bundle
export default defineUnitPack({ key, version, units, triggers })
// 4. Run something
runFlow({ runId, graph, eventStore, unitResolver })
// 5. Read the projection
fold(events) → { run, steps }
// 6. Tenant-scoped DB
await withTenantTx(orgId, tx => tx.flow.findMany())
```
