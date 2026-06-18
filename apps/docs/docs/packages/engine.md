---
sidebar_position: 5
title: '@ncb/engine'
---

# @ncb/engine

The flow execution runtime. Pure TypeScript — no Fastify, no Next, no Prisma imports. Consumed by `apps/worker`.

## Files

```
packages/engine/src/
├── index.ts         barrel
├── graph.ts         FlowGraphSchema + graph types + BranchConditionSchema/BranchPathSchema/BranchesSchema
├── walker.ts        runFlow (orchestrates one run end-to-end, follows branches)
├── executor.ts      executeStep (one node, validate → run → validate → events)
├── branch-eval.ts   evaluateCondition, evaluateBranchPath, selectMatchingPaths
├── context.ts       buildRunContext, silentLogger
├── events.ts        RunEvent types + interfaces
├── event-store.ts   EventStore interface + InMemoryEventStore
├── fold.ts          fold(events) → { run, steps }
├── resolver.ts      {{ steps.<id>.output.<dotPath> }} interpolation
└── bullmq.ts        RUN_QUEUE_NAME, createRunQueue, mountRunWorker
```

`executor.ts` and `walker.ts` are split: the walker handles graph traversal and retries, the executor handles the single-step lifecycle. Both `apps/worker` (full runs) and `apps/api` (the per-step test endpoint in [`routes/flow-node-test.ts`](../apps/api#single-step-test-post-apiflowsflowidnodesnodeidtest-run)) call `executeStep` directly.

## Exports (`@ncb/engine`)

Grouped by purpose:

- **Graph** — `FlowGraphSchema`, `FlowGraph`, `BranchConditionSchema`, `BranchPathSchema`, `BranchesSchema`, `BranchOperator`, `BranchCondition`, `BranchPath`, `Branches`, graph types + utils
- **Branch evaluation** — `evaluateCondition`, `evaluateBranchPath`, `selectMatchingPaths`
- **Events** — `RunEvent`, event payload types
- **EventStore** — `EventStore` interface, `InMemoryEventStore`
- **Projection** — `fold(events → { run, steps })`, projection types
- **Resolver** — `resolveExpressions(value, scope)` for `{{ steps.<id>.output.<path> }}` interpolation
- **Context** — `buildRunContext(opts)`, `silentLogger`
- **Executor** — `executeStep`, `UnitResolver`
- **Walker** — `runFlow(args) → result`, `ConnectionLoader` type

## Exports (`@ncb/engine/bullmq`)

```ts
export const RUN_QUEUE_NAME = 'ncb.runs';

export interface RunJobData {
  runId: string;
  orgId: string;
  flowId?: string;
  graph: FlowGraph;
  triggerInput?: unknown;
  mode?: 'live' | 'test';
}

export function createRunQueue(connection: IORedis): Queue<RunJobData>;

export interface MountRunWorkerOpts {
  connection: IORedis;
  eventStore: EventStore;
  unitResolver: UnitResolver;
  connectionLoader?: ConnectionLoader;
  createKv?: (scope: KvScope) => KvStore;
}
export function mountRunWorker(opts: MountRunWorkerOpts): Worker<RunJobData>;
```

The worker wrapper calls `runFlow(...)`. If the run finishes with a failed status, it throws so BullMQ marks the job failed (and retries per its retry policy).

## Walker behaviour

- **Graph shape:** linear `next` per node + **branching** via `node.branches`. A node may declare a `branches` object with `executionType: 'first_match' | 'all_match'` and an array of `paths`, each with `conditions[]`, sub-`nodes[]`, and optional `next`.
- **Branch evaluation:** `selectMatchingPaths(branches, steps)` evaluates each path's conditions against the upstream step outputs. `first_match` stops at the first true path; `all_match` executes all matching paths. An empty conditions array = fallback (always matches).
- **Per-step lifecycle:** `executeStep` runs `resolveExpressions(node.inputs, scope)`, then `unit.inputs.safeParse(...)`, then `unit.run(ctx)` inside the context, then `unit.outputs.safeParse(...)`, appending events per attempt.
- **Connection injection:** If the walker receives a `connectionLoader`, it resolves `node.connectionId` before executing — the unit receives a typed `ctx.connection`.
- **KV injection:** If `createKv` is provided, `ctx.kv` is wired to a real Redis-backed store (namespaced by org + flow).
- **Retries:** per-node retry with backoff. **Non-retryable** error codes that bail immediately: `engine.input_invalid`, `engine.output_invalid`, `engine.unit_not_found`.
- **Emitted run-level events:** `run.started`, `run.completed`, `run.failed`.
- **Idempotency key per attempt:** real (`computeIdempotencyKey` over `runId + nodeId + attempt + inputs hash`).

## Interpolation

`{{ steps.<nodeId>.output.<dotPath> }}`. The resolver has two modes:

- **Full-string template** (whole value is one `{{ ... }}`) — returns the resolved value with its original type preserved (number stays number, object stays object).
- **Interpolation inside a longer string** — non-string values are `JSON.stringify`'d.

## Folding (`fold(events)`)

Pure function: any subsequence of events folds to the same `{ run, steps }` shape that `run_steps` projects to. This is the basis for:

- **Crash recovery** — drop `run_steps`, refold the event log.
- **Replay** — see [Architecture › Event sourcing](../architecture/event-sourcing).
- **Contract test** — `contracts/event-log.spec.ts` (passing) runs a 3-node flow with a 2-attempt retry and asserts `fold(log) deepEqual fold([...log])`.

## RunContext stubs (still)

`buildRunContext` returns a context whose **`fetch`/`waitFor`/`sleep`** throw "not wired in engine MVP". `ctx.kv` is wired to a real Redis-backed store when the worker passes `createKv`; otherwise it’s a no-op (`get → null`, `set/del → noop`). Units that don't use those capabilities work end-to-end today; units that do will throw at runtime. `ctx.logger`, `ctx.emit`, `ctx.recordUsage`, identity fields, `ctx.connection`, and `ctx.idempotencyKey` are all real.

## Internal note

The only `as` cast in the engine is at the event-deserialisation boundary inside `fold` (`RunEvent.payload` is `Record<string, unknown>`, not a Zod schema). Kept deliberately narrow.

## Deferred per slice scope

isolated-vm sandbox · JSONata · `ctx.fetch`/`waitFor`/`sleep` impls · Prisma-backed `EventStore` · idempotency dedupe · loops · parallel execution.
