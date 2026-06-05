# Wishflow — Workflow Builder

**Wishflow** is a self-hosted, multi-tenant no-code workflow builder — a tool for designing, running, and monitoring automated workflows without writing code. Every customer is an organisation in the same system, isolated from the others; no tenant is special-cased anywhere in the codebase.

> **Status:** Phase 0 (repo & infra foundation) complete. Phase 1 (data model & auth) is next.

## What it does

A workflow is a graph of **units**. You build it visually on a canvas: drop in a trigger, wire up units, configure each one, test it with sample data, and activate it.

When a trigger fires, the engine walks the graph and runs each unit in turn, feeding the resolved outputs of upstream units into the inputs of downstream ones. Every state transition is written to an event log, so a run can be inspected, rebuilt after a crash, or replayed from scratch.

## Core concepts

- **Unit** — a single step in a workflow (send an email, call an API, branch on a condition, pause, prompt an LLM, read/write a record). This is the term used everywhere in code and docs.
- **Flow** — a graph of units plus its trigger. Flows are versioned: old flows keep running unchanged when a new unit version ships.
- **Run** — one execution of a flow. Runs are event-sourced — the event log is the source of truth, and step state is a projection of it. Runs can suspend (on a delay or while waiting for an external event) and release the worker until they resume.
- **Organisation** — a tenant. Data is isolated per organisation with Postgres Row-Level Security.

## Built-in units

| Unit | Purpose |
|---|---|
| **Trigger** | Entry point — time-based, event-based, or condition-based |
| **Decision** | Branch the workflow based on conditions over variables |
| **API** | Call a connected external system |
| **Send Email** | Send an email, optionally with an embedded survey |
| **Add Delay** | Pause the workflow (minutes / hours / days) |
| **AI Call** | Prompt an LLM and extract typed, named outputs |
| **Get Record** | Read a record from a connected data system |
| **Create Record** | Create a record in a connected data system |
| **Update Record** | Update a record in a connected data system |

## Architecture

| Area | Choice |
|---|---|
| **Language** | Node.js (LTS) + TypeScript (strict) |
| **Monorepo** | pnpm + Turborepo |
| **Web** | Next.js (App Router), Tailwind v4, shadcn/ui, `@xyflow/react` canvas, TipTap, Monaco, TanStack Query, Zustand |
| **API** | Fastify — REST only, zod-typed routes, internal to the web app |
| **Database** | Postgres 17 via Prisma, with Row-Level Security |
| **Queue / cache** | Valkey 8 + BullMQ |
| **Sandbox** | `isolated-vm` — every step runs isolated |
| **Auth** | Better Auth — organisations, passkeys, 2FA, OAuth |
| **Deploy** | AWS ECS Fargate, provisioned with Terraform |

### Security non-negotiables

Part of the definition-of-done for every feature, not a later hardening pass:

- Email verification, passkeys, and 2FA (required for org owners)
- RLS on every table plus API auth hooks (defense in depth)
- `isolated-vm` sandbox for every step
- SSRF guard with cloud-metadata-IP block on every outbound request from a unit
- KMS envelope encryption for all secrets, with key rotation
- Strict CSP and CSRF protection
- A contract test that fails CI if any API response leaks a secret-named field
- Private subnets for app/data tiers, WAF in front, least-privilege IAM, no long-lived cloud keys

## Phases

Build order. Each phase boundary must pass `pnpm turbo run lint typecheck test build`.

- **Phase 0 — Repo & infra foundation** ✅ *complete*
  pnpm + Turborepo monorepo, strict TypeScript tooling (ESLint, Prettier, Vitest, Changesets, Husky, commitlint), `docker-compose.yml` (Postgres 17, Valkey 8, MinIO, Mailpit), GitHub Actions CI, and a Terraform skeleton for AWS.
- **Phase 1 — Data model & auth**
  Prisma schema for the domain (flows, runs, connections, triggers, event log, audit, usage), Postgres Row-Level Security per tenant, Better Auth (email/password + OAuth + passkeys + 2FA + organisations), and RBAC at org and project level.
- **Phase 2 — Unit SDK & engine core**
  The public Unit SDK (`defineUnit` / `defineTrigger` / `defineUnitPack`), first-party unit packs, the units CLI, runtime unit registry/discovery, the event-sourced execution engine (suspend/resume, retries, `isolated-vm` sandbox), trigger services (webhook/schedule/polling/manual), and the OAuth connection broker.
- **Phase 3 — API surface** *(internal — consumed only by `apps/web`)*
  Fastify routes per domain with auto-generated OpenAPI (zod-typed), transactional audit logging, idempotency keys, and per-org/per-IP rate limiting. The HTTP unit supports every auth scheme.
- **Phase 4 — Web builder** *(parallel with Phase 3)*
  Next.js builder: step-by-step and canvas editing modes over one graph, schema-generated config forms, the data picker, per-step and full-flow test runs, versioning UI, run history with replay, connections UI, and org/team settings.
- **Phase 5 — Observability, security hardening, deploy**
  OpenTelemetry tracing, SLO dashboards, Sentry, secrets/KMS rotation, feature flags, expand/contract migration linting, graceful worker shutdown, SDK contract tests, a full security pass, and the production deploy to ECS Fargate.
- **Phase 6 — Post-MVP** *(not built now; design must not block it)*
  Custom-code units, a community unit marketplace, an AI agent unit, SSO/SCIM, billing, and per-tenant fair-share scheduling.

## Repo layout

```
wishflow/
├── apps/
│   ├── web/                Next.js builder UI + survey pages
│   ├── api/                Fastify REST API (internal to web)
│   └── worker/             BullMQ workers (engine, scheduler, webhook dispatcher)
├── packages/
│   ├── db/                 Prisma schema, migrations, tenant-scoped client
│   ├── auth/               Better Auth shared instance
│   ├── sdk/                Unit SDK (ctx, types, helpers)
│   ├── units/              Unit packs (gmail, pipedrive, drive, sheets, ai, …)
│   ├── units-cli/          Scaffolding CLI for new unit packs
│   ├── shared/             Shared types, errors, schemas
│   ├── config/             Shared eslint, tsconfig, vitest configs
│   └── ui/                 shadcn/ui components + survey builder + editors
├── contracts/              Contract test specs
├── infra/terraform/        AWS infrastructure
├── docker-compose.yml      Local dev: Postgres, Valkey, MinIO, Mailhog
└── README.md
```

## Local development

```bash
# Prerequisites: Node LTS, pnpm, Docker
pnpm install
docker compose up -d              # Postgres, Valkey, MinIO, Mailhog
pnpm db:migrate                   # Apply Prisma migrations
pnpm db:seed                      # Seed first org + first user
pnpm dev                          # Run web + api + worker in parallel
```

Then open `http://localhost:3000`. Required environment variables are documented in `.env.example`; in real environments secrets come from a secrets manager.

## Testing

Every feature ships with its contract test written **first**. Five test layers — unit, contract, integration, e2e, chaos.

CI gates run in order (an earlier failure short-circuits the rest):

1. Lint + format
2. Typecheck
3. Unit tests
4. Contract tests (mandatory)
5. Integration tests
6. Build

No feature merges without its contract spec.

## License

Proprietary.
