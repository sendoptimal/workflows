---
sidebar_position: 3
title: Conventions
---

# Conventions

## Naming

- **Units**, never "pieces" or "nodes" in code or docs. The PRD says "nodes"; the codebase says "units". The mapping is 1:1.
- File names: `kebab-case.ts`. Component files: `PascalCase.tsx`.
- Package names: `@ncb/<thing>` for libraries, `@ncb/<app>` for apps.
- Unit pack `key`: short lowercase identifier (`utils`, `gmail`, `pipedrive`). One per pack, globally unique.
- Unit `key`: short lowercase identifier, scoped to its pack.

## TypeScript

- `strict` always on. `any` is banned; use precise types, generics, or `unknown` + narrowing.
- Use `import type` for type-only imports (`consistent-type-imports` is enforced).
- For overrides, use `public override readonly` — TS 6 is stricter about `override`.
- App packages on NodeNext need `"types": ["node"]` in their tsconfig.

## Errors

- Extend `NcbError` from `@ncb/shared`. Always set `cause` when wrapping.
- SDK-side errors live in `@ncb/sdk/errors` and are named after the failure (`SsrfBlockedError`, `UnitInputValidationError`, …).

## Logging

- `console.log` is forbidden; `console.warn` / `console.error` are allowed via lint override.
- In units, use `ctx.logger.{debug,info,warn,error}` — never `console.*`.

## Tests

- Unit tests live next to source in `__tests__/`.
- Contract specs live in [`contracts/`](https://github.com/) and are mandatory before merge.
- A test stub is an `it.todo('describe the invariant')`. `no-empty-function` is off in `*.spec.ts` / `*.test.ts` so empty bodies don't trip lint.

## Commits

- Conventional Commits (enforced by commitlint).
- `feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `test:`, `build:`, `ci:`.

## Files you don't edit by hand

- `packages/db/src/generated/**` — Prisma output.
- Anything under `dist/`, `.next/`, `.turbo/`, `.docusaurus/`, `build/`, `coverage/`.
