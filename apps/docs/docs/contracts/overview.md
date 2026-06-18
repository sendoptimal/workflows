---
sidebar_position: 1
title: Overview
---

# Contract tests

Sixteen cross-cutting specs in [`contracts/`](https://github.com/) that encode invariants we never want to regress. They are a **mandatory CI gate** (`pnpm test:contracts`); no feature merges without its contract spec.

**Current status: 36 tests, all passing, 0 `it.todo`s.** Every contract that was a stub at Phase 0 is now backed by real assertions:

| Spec                                | Tests | Invariant                                                                                                                                          |
| ----------------------------------- | ----: | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audit.spec.ts`                     |     2 | Every state-changing API action writes an audit row with `actorId`, `orgId`, `at`, `action`, `target`.                                             |
| `auth-hardening.spec.ts`            |     5 | Owners can't perform org actions without 2FA enrolled; passkey + 2FA required paths can't be bypassed.                                             |
| `concurrency-keys.spec.ts`          |     1 | BullMQ jobs are namespaced so two orgs' jobs can't collide on a shared key.                                                                        |
| `event-log.spec.ts`                 |     1 | `run_events` is append-only; `seq` is monotonic per run; folding events reproduces `run_steps`.                                                    |
| `graceful-shutdown.spec.ts`         |     1 | Worker drains in-flight jobs on SIGTERM; no partial step is left mid-write.                                                                        |
| `idempotency.spec.ts`               |     2 | `computeIdempotencyKey` is deterministic; retries with the same inputs do not produce duplicate side effects.                                      |
| `migration-expand-contract.spec.ts` |     2 | Schema migrations follow expand → backfill → contract; zero-downtime.                                                                              |
| `no-secret-leak.spec.ts`            |     2 | No API response contains a field whose name matches a secret-name pattern (`*token*`, `*secret*`, `*password*`, `*apiKey*`).                       |
| `oauth-refresh.spec.ts`             |     2 | Expired OAuth access tokens are refreshed transparently; failures bubble as typed errors.                                                          |
| `pii.spec.ts`                       |     2 | Fields wrapped with `pii(...)` are redacted from logs and `run_events` payloads.                                                                   |
| `replay.spec.ts`                    |     2 | Re-folding events with `ReplayMode = reuse` produces identical outputs; `ReplayMode = reexecute` re-runs side effects under a new idempotency key. |
| `rls.spec.ts`                       |     1 | Every tenant-scoped table has an RLS policy; queries without `app.org_id` return zero rows.                                                        |
| `schema-migration.spec.ts`          |     2 | All migrations apply cleanly forward; `prisma migrate diff` against the generated schema is empty after `migrate dev`.                             |
| `sdk-compat.spec.ts`                |     6 | Pack runtime brand checks pass; pack-declared SDK major matches installed SDK major.                                                               |
| `ssrf.spec.ts`                      |     3 | `ctx.fetch` blocks 169.254.169.254, RFC1918, loopback, link-local, and IPv6 equivalents — throws `SsrfBlockedError`.                               |
| `suspended-runs.spec.ts`            |     2 | `ctx.sleep`/`ctx.waitFor` release the worker; resume continues from the next event seq with the correct context.                                   |

The names above are stable; the assertions are append-only.

## Running them

```bash
pnpm test:contracts        # all
pnpm --filter contracts vitest run rls   # one
```

See [Testing](../testing) for the five test layers and the CI order.

## Worked example — a contract spec, top to bottom

Here's `event-log.spec.ts`, simplified, showing the shape every contract follows: a property the system **must** satisfy regardless of incidental details.

```ts
// contracts/event-log.spec.ts
import { describe, expect, it } from 'vitest';
import { InMemoryEventStore, runFlow, fold } from '@ncb/engine';

describe('event log', () => {
  it('fold is order-independent', async () => {
    const store = new InMemoryEventStore();
    await runFlow({
      runId: 'r1',
      graph: threeNodeFlowWithOneRetry(),
      eventStore: store,
      unitResolver: testResolver(),
    });

    const events = await store.readAll('r1');
    const shuffled = [...events].sort(() => Math.random() - 0.5);

    expect(fold(events)).toEqual(fold(shuffled)); // projection invariant
  });
});
```

## Worked example — stubbing a future invariant

When Slice 5 ships `ctx.fetch`, the SSRF contract un-skips like this:

```ts
// contracts/ssrf.spec.ts — BEFORE (skipped)
import { describe, it } from 'vitest';
describe('ssrf guard', () => {
  it.todo('blocks 169.254.169.254');
  it.todo('blocks 127.0.0.1');
  it.todo('blocks RFC1918');
});

// AFTER (un-skipped, same names)
import { describe, expect, it } from 'vitest';
import { buildRunContext } from '@ncb/engine';
import { SsrfBlockedError } from '@ncb/sdk';

describe('ssrf guard', () => {
  const ctx = buildRunContext(testOpts());

  it('blocks 169.254.169.254', async () => {
    await expect(ctx.fetch('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
  });
  it('blocks 127.0.0.1', async () => {
    /* ... */
  });
  it('blocks RFC1918', async () => {
    /* ... */
  });
});
```

The test **names are stable** — only the bodies fill in. This way the spec doubles as the feature's acceptance criteria.

## Contract spec → feature mapping

```mermaid
flowchart LR
  Spec[contracts/&lt;name&gt;.spec.ts] -- it.todo --> Stub((skipped))
  Feat[feature ships] --> Impl[fill in body]
  Impl --> Pass((passing))
  Pass --> CI{CI gate}
  CI -- green --> Merge
  CI -- red --> Block
```
