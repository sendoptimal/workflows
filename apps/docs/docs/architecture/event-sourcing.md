---
sidebar_position: 3
title: Event sourcing
---

# Event-sourced runs

A **run** is one execution of a flow. Its full history lives in `run_events` (append-only). `run_steps` is a derived projection that the UI and queries read from.

## Why

- **Crash safety.** Worker dies mid-flow → restart, fold events, resume at the last completed step.
- **Replay.** Re-run a flow with the same inputs by re-folding past events (with `ReplayMode` deciding whether to reuse or re-execute side effects).
- **Suspension.** `ctx.sleep(duration)` and `ctx.waitFor(event)` emit a suspended event that releases the worker. A scheduler or webhook resumes the run later.
- **Audit.** Every state transition is durable, time-ordered, and immutable.

## Event shape (conceptual)

| Field     | Notes                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------- |
| `runId`   | UUID                                                                                                    |
| `seq`     | Monotonic per run                                                                                       |
| `type`    | `RunStarted` / `StepStarted` / `StepSucceeded` / `StepFailed` / `Suspended` / `Resumed` / `RunFinished` |
| `nodeId`  | Graph node this event belongs to                                                                        |
| `stepId`  | Per-attempt id within a node                                                                            |
| `attempt` | Retry counter                                                                                           |
| `at`      | Timestamp                                                                                               |
| `payload` | Event-specific data (inputs, output, error, suspension key)                                             |

The actual types live in [`packages/engine/src/events.ts`](https://github.com/) (see [engine package page](../packages/engine)).

## Projection

`run_steps` is updated as events are appended. It holds the _current_ status of every node for fast UI reads. A rebuild from events must be deterministic and produce the same `run_steps` rows.

## Idempotency

Every unit execution computes an idempotency key (see [`@ncb/sdk`](../packages/sdk) → `computeIdempotencyKey`) from `runId + nodeId + attempt + inputs hash`. External side effects (HTTP `POST`, DB writes) should be guarded by this key so retries are safe.

## A worked example — 3-node flow with one retry

Take the flow `trigger → fetch_user → send_email`. The `fetch_user` step fails the first attempt with a 5xx, succeeds on attempt 2.

```mermaid
sequenceDiagram
  participant W as Worker
  participant E as Engine
  participant ES as EventStore
  participant U as Unit
  W->>E: runFlow(graph, runId)
  E->>ES: run.started
  E->>U: trigger.run(ctx)
  U-->>E: { event: {...} }
  E->>ES: step.succeeded {nodeId:'trigger', attempt:1}
  E->>U: fetch_user.run(ctx)   (attempt 1)
  U-->>E: throw 503
  E->>ES: step.failed {nodeId:'fetch_user', attempt:1, retryable:true}
  E->>U: fetch_user.run(ctx)   (attempt 2)
  U-->>E: { user: {...} }
  E->>ES: step.succeeded {nodeId:'fetch_user', attempt:2}
  E->>U: send_email.run(ctx)
  U-->>E: { id: 'gmail-msg-...' }
  E->>ES: step.succeeded {nodeId:'send_email', attempt:1}
  E->>ES: run.completed
```

After the run, `run_events` looks like:

```jsonc
[
  { "seq": 1, "type": "run.started" },
  { "seq": 2, "type": "step.succeeded", "nodeId": "trigger", "attempt": 1 },
  {
    "seq": 3,
    "type": "step.failed",
    "nodeId": "fetch_user",
    "attempt": 1,
    "error": { "code": "http.503" },
  },
  { "seq": 4, "type": "step.succeeded", "nodeId": "fetch_user", "attempt": 2 },
  { "seq": 5, "type": "step.succeeded", "nodeId": "send_email", "attempt": 1 },
  { "seq": 6, "type": "run.completed" },
]
```

Folding this with `fold(events)` (see [`@ncb/engine`](../packages/engine#folding-foldevents)) yields:

```jsonc
{
  "run": { "status": "completed", "startedAt": "...", "completedAt": "..." },
  "steps": {
    "trigger": { "status": "succeeded", "attempts": 1 },
    "fetch_user": { "status": "succeeded", "attempts": 2 },
    "send_email": { "status": "succeeded", "attempts": 1 },
  },
}
```

**Invariant:** `fold([...events])` is order-independent for the projection result — the contract spec [`event-log.spec.ts`](../contracts/overview) shuffles the array and asserts deep equality.

## Crash recovery walkthrough

1. Worker dies between `seq=4` and `seq=5`.
2. New worker boots, picks up the same job (BullMQ retry).
3. Engine reads `run_events` for `runId`, calls `fold(...)` → sees `fetch_user` succeeded, `send_email` not yet started.
4. Engine resumes at `send_email`. The previously computed `idempotencyKey` for `fetch_user` is never reused — the engine already has its output cached in the event log.

## Suspension walkthrough — `ctx.sleep('1h')`

```mermaid
sequenceDiagram
  participant U as Unit
  participant E as Engine
  participant ES as EventStore
  participant S as Scheduler
  U->>E: ctx.sleep('1h')
  E->>ES: suspended { resumeAt: now+1h, key: 'sleep:<runId>:<nodeId>' }
  E-->>U: throw SuspendedError  (releases the worker job)
  Note over E: worker job ACK'd; run is now dormant
  S->>S: 1h later
  S->>ES: append resumed { key: 'sleep:...' }
  S->>E: enqueue run.execute with same runId
  E->>ES: fold(events) → resume after the suspending node
```

The same shape works for `ctx.waitFor(eventName)` — except the resume trigger is an external event hitting `/hooks/...` rather than the scheduler.
