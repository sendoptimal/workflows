---
sidebar_position: 3
title: "@ncb/units-utils"
---

# @ncb/units-utils

The **reference unit pack**. Use this as the template when authoring a new pack. Ships four trivial units: `uuid`, `hash`, `base64_encode`, `base64_decode`.

## Layout

```
packages/units-utils/
├── package.json           keyword: "ncb-unit-pack"  ← discovery gate
├── src/
│   ├── index.ts           default export = defineUnitPack(...)
│   └── units/
│       ├── uuid.ts
│       ├── hash.ts
│       └── base64.ts
└── vitest.config.ts
```

## The pack entry

```ts
// src/index.ts
import { defineUnitPack } from '@ncb/sdk';
import { uuid } from './units/uuid.js';
import { hash } from './units/hash.js';
import { base64Encode, base64Decode } from './units/base64.js';

const pack = defineUnitPack({
  key: 'utils',
  displayName: 'Utilities',
  version: '0.1.0',
  units: [uuid, hash, base64Encode, base64Decode],
});

export default pack;
export { uuid, hash, base64Encode, base64Decode };
```

## A unit

```ts
// src/units/uuid.ts
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

export const uuid = defineUnit({
  key: 'uuid',
  displayName: 'Generate UUID',
  category: 'utility',
  version: 1,
  inputs: z.object({}),
  outputs: z.object({ id: z.string().uuid() }),
  run: async () => ({ id: randomUUID() }),
});
```

## How to author a new pack

See the full walkthrough in [Development › Workflows › adding a unit pack](../development/workflows#adding-a-new-unit-pack).

## Worked example — trace a `hash` execution

A flow contains one `hash` node with `inputs.input = 'hello'`. From enqueue to event:

```mermaid
sequenceDiagram
  participant API
  participant Q as Valkey (ncb.runs)
  participant W as Worker
  participant Reg as UnitRegistry
  participant H as hash unit
  participant ES as EventStore
  API->>Q: enqueue { runId, graph: [{key:'hash', inputs:{input:'hello'}}] }
  Q->>W: pull job
  W->>Reg: getUnit('utils', '0.1.0', 'hash')
  Reg-->>W: { inputs, outputs, run }
  W->>H: run({ inputs: { input: 'hello' }, ... })
  H-->>W: { value: '2cf24dba...' }
  W->>ES: append step.succeeded { output: { value: '2cf24...' } }
  W->>ES: append run.completed
```

What the registry looks like in memory after `bootRegistry()`:

```ts
Map {
  'utils' => Map {
    '0.1.0' => {
      pack: { key:'utils', version:'0.1.0', units:[...4] },
      units: Map {
        'uuid'          => { ..., run: <fn>, isVersioned: false },
        'hash'          => { ..., run: <fn>, isVersioned: false },
        'base64_encode' => { ..., run: <fn>, isVersioned: false },
        'base64_decode' => { ..., run: <fn>, isVersioned: false },
      },
    },
  },
}
```
