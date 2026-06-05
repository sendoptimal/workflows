---
sidebar_position: 10
title: "@ncb/config"
---

# @ncb/config

Shared base configs for ESLint, TypeScript, and Vitest. Every package extends from here so rules and compiler options stay aligned.

## What's exported

- **`eslint.config.mjs`** at the repo root is the actual flat config; package configs re-export it. `@ncb/config` is referenced as a devDependency of every package so future shared rules can ship via this package.
- **`tsconfig.base.json`** — strict TS 6 settings (`ES2023`, `verbatimModuleSyntax`, `noUncheckedIndexedAccess`, etc.).
- **Vitest** — workspace config lives at the repo root (`vitest.config.ts` with `test.projects`).

## Key lint rules (defined at root)

- `@typescript-eslint/no-explicit-any` — error. `any` is banned.
- `@typescript-eslint/no-unsafe-*` — all error. Forces narrowing of `unknown` at boundaries.
- `@typescript-eslint/consistent-type-imports` — error.
- `no-console` — warn (allows `console.warn`, `console.error`).
- `eqeqeq` — error.
- Override for `**/*.{spec,test}.ts`: `no-empty-function` off (contract stubs are intentionally empty).

## TS 6 gotchas codified here

- `NcbError.cause` needs `public override readonly cause`.
- Apps using NodeNext (`apps/api`, `apps/worker`, `packages/units-cli`) must set `"types": ["node"]` in their tsconfig.
- `packages/sdk` needs `"types": ["node"]` and a `@types/node` devDep (uses `crypto`, `AbortSignal`, `Buffer`).

## Worked examples — lint rules in action

### `no-explicit-any` (error)

```ts
// ❌ lint error
function parse(input: any) { return JSON.parse(input); }

// ✅ use unknown + narrow
function parse(input: unknown): unknown {
  if (typeof input !== 'string') throw new TypeError('expected string');
  return JSON.parse(input);
}
```

### `consistent-type-imports` (error)

```ts
// ❌
import { FastifyRequest } from 'fastify';

// ✅
import type { FastifyRequest } from 'fastify';
```

### `no-unsafe-assignment` (error)

```ts
// ❌ — the JSON.parse result is `any`, RHS leaks unsafely
const config = JSON.parse(raw);

// ✅ — validate at the boundary with zod
const config = ConfigSchema.parse(JSON.parse(raw));
```

### Spec-file override — `no-empty-function` off

```ts
// contracts/foo.spec.ts — stubs are intentionally empty
import { describe, it } from 'vitest';

describe('foo invariant', () => {
  it.todo('rejects negative IDs', () => {});      // ✅ no lint warning here
});
```

## Vitest workspace example

```ts
// vitest.config.ts (root)
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    projects: [
      'packages/*/vitest.config.ts',
      'apps/*/vitest.config.ts',
      'contracts/vitest.config.ts',
    ],
  },
});
```

Run a single project: `pnpm --filter @ncb/engine test`. Run everything: `pnpm test`.
