---
sidebar_position: 2
title: Monorepo layout
---

# Monorepo layout

```
ncb-w/
├── apps/
│   ├── web/        Next.js builder UI + survey pages
│   ├── api/        Fastify REST (internal to web)
│   ├── worker/     BullMQ consumers + unit-pack registry
│   └── docs/       This Docusaurus site
├── packages/
│   ├── sdk/         defineUnit / defineUnitPack / RunContext (unit author API)
│   ├── units/       Umbrella re-export of first-party packs
│   ├── unit-utils/  Reference pack (uuid, hash, base64) — the template
│   ├── units-cli/   `ncb-units` binary to scaffold new packs (stub today)
│   ├── engine/      Graph walker + executor + BullMQ adapter
│   ├── db/          Prisma schema (multi-file), TenantPrismaService
│   ├── auth/        Better Auth shared instance (server + client)
│   ├── shared/      Errors, schemas, common types
│   ├── ui/          shadcn/ui + survey builder + variable-aware editors
│   └── config/      Shared eslint / tsconfig / vitest presets
├── contracts/       Cross-cutting contract specs (CI gate)
├── docs/            Authoring source: PLAN.md, PRD-extracted.md, gap analysis
├── infra/terraform/ AWS infrastructure (ECS Fargate, RDS, ElastiCache)
└── docker-compose.yml   Local Postgres 17 + Valkey 8 + MinIO + Mailhog
```

## Dependency direction

```mermaid
flowchart TB
  web --> auth & ui & shared
  api --> auth & db & shared
  worker --> engine & db & shared
  engine --> sdk & shared
  unit-utils --> sdk
  units --> unit-utils
  sdk --> shared
  auth --> db
```

Hard rule: nothing in `packages/sdk` may import from `engine`, `db`, `api`, or `worker`. The SDK is the stable contract; the engine _injects_ concrete implementations of its types at runtime.

## Workspace tooling

- `pnpm-workspace.yaml` globs `apps/*`, `packages/*`, and `contracts`.
- Turbo tasks: `build`, `dev`, `lint`, `typecheck`, `test`, `clean`. `build`/`lint`/`typecheck`/`test` depend on `^build` (upstream builds first).
- Each package has its own `eslint.config.mjs` re-exporting the root flat config and its own `vitest.config.ts`.
- TS strict via `tsconfig.base.json` (target ES2023, `verbatimModuleSyntax`, `noUncheckedIndexedAccess`, etc.).

## Worked example — build order in practice

Run `pnpm turbo run build`. Turbo computes the topological order from the dependency graph above:

```mermaid
flowchart TB
  shared --> sdk
  sdk --> unit-utils
  unit-utils --> units
  shared --> db & engine
  sdk --> engine
  db --> auth
  shared & auth & db --> api
  shared & engine & db --> worker
  shared & auth & ui --> web
```

The first thing built is `@ncb/shared` (no deps). `@ncb/sdk` waits for `shared`. `@ncb/engine` waits for `sdk` + `shared`. The three apps build last, in parallel.

What this means in practice:

```bash
# fast path — only one package changed
pnpm turbo run build --filter='@ncb/sdk...'   # builds sdk + everything that depends on it

# cold cache, full build, on this machine: ~45s
# warm cache (no source changes): ~2s  — turbo restores outputs from .turbo/
```

If you ever see `Module '@ncb/foo' has no exported member 'X'` during typecheck, it almost always means: you added the export, ran typecheck without rebuilding `@ncb/foo`, and the downstream package is still reading the stale `dist/`. Fix: `pnpm --filter @ncb/foo build` first.
