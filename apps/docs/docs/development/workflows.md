---
sidebar_position: 2
title: Common workflows
---

# Common workflows

## Daily

```bash
pnpm dev                            # everything in parallel
pnpm --filter @ncb/api dev          # just one app
pnpm --filter @ncb/worker dev       # worker watch mode
```

## Adding a new unit pack

Until [`@ncb/units-cli`](../packages/units-cli) lands, scaffold by copy:

```bash
cp -r packages/units-utils packages/unit-<name>
cd packages/unit-<name>
# 1. edit package.json: rename, keep "keywords": ["ncb-unit-pack"]
# 2. clear src/units/ and rewrite src/index.ts
# 3. add to root pnpm-workspace.yaml only if not under packages/* (already globbed)
pnpm install
pnpm --filter @ncb/unit-<name> build
```

### Author a unit

```ts
import { defineUnit } from '@ncb/sdk';
import { z } from 'zod';

export const myUnit = defineUnit({
  key: 'my_unit',
  displayName: 'My Unit',
  category: 'utility', // see UNIT_CATEGORIES
  version: 1,
  inputs: z.object({ name: z.string() }),
  outputs: z.object({ greeting: z.string() }),
  run: async (ctx) => {
    ctx.logger.info('hi', { name: ctx.inputs.name });
    return { greeting: `hello, ${ctx.inputs.name}` };
  },
});
```

### Bundle into the pack

```ts
// src/index.ts
import { defineUnitPack } from '@ncb/sdk';
import { myUnit } from './units/my-unit.js';

export default defineUnitPack({
  key: 'mypack',
  displayName: 'My Pack',
  version: '0.1.0',
  units: [myUnit],
});
```

### Verify discovery

```bash
pnpm --filter @ncb/worker build
node apps/worker/dist/main.js
# → [worker] N pack(s), M unit(s)
```

If your pack didn't show up, check:

1. `package.json` has `"keywords": ["ncb-unit-pack"]`.
2. The package is built (the discoverer reads `exports['.']`).
3. The pack is **default-exported** from the entry (or any named export passes `isUnitPackDefinition`).

## Promote a unit to v2 (non-breaking)

Switch `defineUnit({ version: 1, ... })` to `defineVersionedUnit(...)`:

```ts
export const myUnit = defineVersionedUnit({
  key: 'my_unit',
  displayName: 'My Unit',
  category: 'utility',
  defaultVersion: 2,
  versions: {
    1: { inputs: oldIn, outputs: oldOut, run: oldRun },
    2: { inputs: newIn, outputs: newOut, run: newRun },
  },
});
```

Old flows pinned to v1 continue resolving to v1; new flows pick v2.

## Database

```bash
pnpm --filter @ncb/db prisma migrate dev --name <slug>
pnpm --filter @ncb/db prisma generate
pnpm --filter @ncb/db prisma studio
```

## Quality gates locally

```bash
pnpm format                  # prettier --write
pnpm lint                    # turbo run lint
pnpm typecheck               # turbo run typecheck
pnpm test                    # unit tests
pnpm test:contracts          # contract suite
turbo run lint typecheck test build   # full CI mirror
```

## Changesets (when a release is needed)

```bash
pnpm changeset               # write a changeset
pnpm version-packages        # apply versions
```

## End-to-end walkthrough — wire a webhook trigger to a flow

Goal: when GitHub posts to `/hooks/<publicId>`, run a flow that just logs the issue title.

### 1. Seed a trigger row

The DB shape is in [`packages/db/prisma/models/trigger.prisma`](../packages/db#layout). For local dev, write a script (or use `prisma studio`):

```ts
// scripts/seed-trigger.ts
import { getPrismaClient } from '@ncb/db';
import { randomBytes, randomUUID } from 'node:crypto';

const prisma = getPrismaClient();
const trigger = await prisma.trigger.create({
  data: {
    flowId: '<your flow id>',
    type: 'webhook',
    publicId: randomUUID(),
    hmacSecret: randomBytes(32).toString('hex'),
  },
});
console.log({ url: `/hooks/${trigger.publicId}`, secret: trigger.hmacSecret });
```

Run: `tsx scripts/seed-trigger.ts`.

### 2. Fire it with curl

See [Setup › smoke check step 5](./setup#worked-example--a-fresh-clone-smoke-check) for the exact `openssl` HMAC computation.

### 3. What happens inside

```mermaid
sequenceDiagram
  participant Curl
  participant API as POST /hooks/:publicId
  participant DB
  participant Q as ncb.runs
  participant W as Worker
  participant E as Engine
  Curl->>API: POST + x-ncb-signature
  API->>DB: trigger = getWebhookTriggerByPublicId(publicId)
  API->>API: verifyWebhookSignature(raw, header, trigger.hmacSecret)
  API->>DB: claimDedupeKey(triggerId, idempotencyKey)
  API->>DB: captureTriggerSample (cap=10)
  API->>DB: resolveLiveDeployment(flowId, env='live') → graph
  API->>Q: enqueue run.execute { runId, orgId, graph, triggerInput }
  API-->>Curl: 202 { runId, enqueued }
  Q->>W: pull job
  W->>E: runFlow(graph, runId)
  E-->>W: appended events, status='completed'
```

### 4. Watch it

```bash
# tail run events
psql $DATABASE_URL -c "SELECT seq, type, node_id FROM run_events WHERE run_id='<runId>' ORDER BY seq;"
```

### 5. Common failure modes

| Status | Body                            | Meaning                                                                   |
| ------ | ------------------------------- | ------------------------------------------------------------------------- |
| 401    | `{ code: 'sig_mismatch' }`      | HMAC didn't match — you signed the wrong bytes                            |
| 200    | `{ duplicate: true }`           | `idempotencyKey` already claimed; this is **success** for retry semantics |
| 404    | `{ code: 'trigger_not_found' }` | publicId doesn't exist                                                    |
| 422    | `{ code: 'graph_invalid' }`     | the flow's live deployment has an invalid graph                           |
