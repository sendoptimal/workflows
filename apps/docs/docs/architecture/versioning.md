---
sidebar_position: 5
title: Versioning
---

# Versioning

Three independent version axes coexist:

| What                     | Identifier                                                                 | Why                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Flow definition**      | `flow.version` (integer, per flow)                                         | Editing a published flow creates a new version; in-flight runs keep using the old graph.                                                   |
| **Unit pack**            | `pack.version` (semver string)                                             | A pack is an npm-style package. Installing a new version coexists with the old; running flows reference an exact version.                  |
| **Unit (within a pack)** | `unit.version` (integer, optional multi-version via `defineVersionedUnit`) | A pack can ship `uuid v1` and `uuid v2` at the same time. Old flows pinned to v1 keep working; new flows pick the pack's `defaultVersion`. |

## Why three axes

A bug fix to a single unit must not force every flow to re-test. Conversely, replacing a flow's graph must not force every connected unit to bump.

## Registry key

The worker's `UnitRegistry` keys executable units by the tuple:

```
(packKey, packVersion, unitKey, unitVersion?)
```

`unitVersion` is omitted for single-version units (`defineUnit`) and required for versioned ones (`defineVersionedUnit`). Lookups are O(1) — see [Packages › worker registry](../apps/worker).

## SDK version

`SDK_PACKAGE_VERSION` is exported from `@ncb/sdk`. A pack records the SDK version it was authored against; the engine rejects packs built against an incompatible major. The [`sdk-compat`](../contracts/overview) contract spec guards this.

## Worked example — shipping a breaking change to a unit

You wrote `hash` v1 that takes a string. Six months later you want to make it accept a buffer too, but the output shape has to change (now returns `{ algo, hex }` instead of `{ value }`). Old flows must not break.

### 1. Promote the unit definition

```ts
// before
export const hash = defineUnit({
  key: 'hash',
  version: 1,
  inputs: z.object({ input: z.string() }),
  outputs: z.object({ value: z.string() }),
  run: async ({ inputs }) => ({ value: sha256(inputs.input) }),
});

// after
export const hash = defineVersionedUnit({
  key: 'hash',
  displayName: 'Hash',
  category: 'utility',
  defaultVersion: 2, // ← new flows pick v2
  versions: {
    1: {
      inputs: z.object({ input: z.string() }),
      outputs: z.object({ value: z.string() }),
      run: async ({ inputs }) => ({ value: sha256(inputs.input) }),
    },
    2: {
      inputs: z.object({ input: z.union([z.string(), z.instanceof(Uint8Array)]) }),
      outputs: z.object({ algo: z.literal('sha256'), hex: z.string() }),
      run: async ({ inputs }) => ({ algo: 'sha256', hex: sha256(inputs.input) }),
    },
  },
});
```

### 2. Bump the pack's semver

```jsonc
// packages/units-utils/package.json
{ "version": "0.2.0" }
```

### 3. What happens at runtime

```mermaid
flowchart TB
  subgraph Flow_A[Flow A &mdash; pinned to utils@0.1.0]
    A1[hash node] -- registry lookup --> A2[(utils 0.1.0,<br/>hash, v1)]
  end
  subgraph Flow_B[Flow B &mdash; new, picks utils@0.2.0]
    B1[hash node] -- registry lookup --> B2[(utils 0.2.0,<br/>hash, v2 default)]
  end
```

Both packs coexist in the worker's `UnitRegistry`. Lookup is `(packKey='utils', packVersion='0.1.0'|'0.2.0', unitKey='hash', unitVersion?)`.

### 4. Flow-version axis is independent

If you also edit Flow A's graph (say, add a `send_email` node after `hash`), you create `flow.version = 2`. Any run that **started** under flow v1 keeps walking the v1 graph through to completion — the worker pulled the snapshot at enqueue time.

So a single in-flight run can be `flow@1 + utils@0.1.0` while a new run is `flow@2 + utils@0.2.0`, all in the same worker process, all type-safe.
