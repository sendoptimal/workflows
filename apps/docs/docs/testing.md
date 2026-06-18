---
sidebar_position: 5
title: Testing
---

# Testing

Five layers, ordered from fastest/cheapest to slowest/most expensive.

| Layer           | What                                                 | Where                              | Tooling                                    |
| --------------- | ---------------------------------------------------- | ---------------------------------- | ------------------------------------------ |
| **Unit**        | Pure functions, single module                        | Each package's `src/**/__tests__/` | Vitest                                     |
| **Contract**    | Cross-cutting invariants (RLS, SSRF, idempotency, …) | `contracts/*.spec.ts`              | Vitest, **mandatory CI gate**              |
| **Integration** | Two or three modules together (e.g. API + DB)        | App-level `__tests__/`             | Vitest + Testcontainers (Postgres, Valkey) |
| **E2E**         | Browser drives real stack                            | TBD                                | Playwright                                 |
| **Chaos**       | Worker crash, network partitions                     | TBD                                | Custom harness                             |

## Vitest workspace

A single workspace config lives at the repo root: [`vitest.config.ts`](https://github.com/) with `test.projects` listing each package. The file **must** be named `vitest.config.ts`; Vitest 4 no longer auto-loads `vitest.workspace.ts`.

## CI gate order

Earlier failures short-circuit later ones:

1. **Lint + format** (Prettier check)
2. **Typecheck** (`turbo run typecheck`)
3. **Unit tests** (`turbo run test`)
4. **Contract tests** (`pnpm test:contracts`) — mandatory
5. **Integration tests**
6. **Build** (`turbo run build`)

No feature merges without its contract spec written **first**.

## Writing a contract spec

1. Add `contracts/<name>.spec.ts`.
2. Start with `it.todo(...)` placeholders covering the invariant.
3. Implement assertions as the feature lands.
4. Add the spec to the table in [Contracts › Overview](./contracts/overview).

## Worked example — a unit test (Layer 1)

```ts
// packages/engine/src/__tests__/fold.spec.ts
import { describe, expect, it } from 'vitest';
import { fold } from '../fold.js';

describe('fold', () => {
  it('counts retries per node', () => {
    const events = [
      { seq: 1, type: 'run.started' },
      { seq: 2, type: 'step.failed', nodeId: 'a', attempt: 1 },
      { seq: 3, type: 'step.succeeded', nodeId: 'a', attempt: 2 },
      { seq: 4, type: 'run.completed' },
    ];
    expect(fold(events).steps.a).toMatchObject({ status: 'succeeded', attempts: 2 });
  });
});
```

Run it:

```bash
pnpm --filter @ncb/engine vitest run fold
```

## Worked example — an integration test (Layer 3)

Uses Testcontainers to spin up a real Postgres for the duration of the test file.

```ts
// apps/api/__tests__/projects.int.spec.ts
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from '../src/main.js';

let pg: Awaited<ReturnType<PostgreSqlContainer['start']>>;
let app: Awaited<ReturnType<typeof build>>;

beforeAll(async () => {
  pg = await new PostgreSqlContainer('postgres:17').start();
  process.env.DATABASE_URL = pg.getConnectionUri();
  await runMigrations();
  app = await build();
});

afterAll(async () => {
  await app.close();
  await pg.stop();
});

describe('GET /api/projects/:id/me', () => {
  it('returns 401 without a session cookie', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/projects/p1/me' });
    expect(res.statusCode).toBe(401);
  });
});
```

## CI gate visualised

```mermaid
flowchart LR
  PR[Pull request] --> L1[1. lint + format]
  L1 -- green --> L2[2. typecheck]
  L2 -- green --> L3[3. unit]
  L3 -- green --> L4[4. contract]
  L4 -- green --> L5[5. integration]
  L5 -- green --> L6[6. build]
  L6 -- green --> Merge((mergeable))
  L1 -- red --> Fail((block))
  L2 -- red --> Fail
  L3 -- red --> Fail
  L4 -- red --> Fail
  L5 -- red --> Fail
  L6 -- red --> Fail
```
