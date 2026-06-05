# Wishflow — Workflow Builder

**Wishflow** is a self-hosted, multi-tenant no-code workflow builder. Every customer is an organisation in the same system; the first reference customer is Wishup (per the [PRD](./PRD_Wishup_Workflow_Builder.pdf)), but no part of the codebase special-cases any tenant.

## Status

**Phase 0 — complete.** Phase 1 (data model + auth) is next.

> **The canonical plan, all locked decisions, and verification snapshots live in [docs/PLAN.md](./docs/PLAN.md).** Update that file whenever a decision changes.

---

## What it does

A workflow is a graph of **units** (the PRD calls them "nodes"). When a trigger fires, the engine walks the graph, runs each unit with the resolved inputs from upstream outputs, and persists every state transition to an event log. The user builds workflows visually, tests them with sample data, and activates them.

### V1 units (the 9 node types in the PRD)

| Unit | Purpose |
|---|---|
| **Trigger** | Time-based / Event-based / Condition-based entry point |
| **Decision** | Branch the workflow based on conditions over variables |
| **API** | Fetch data from a connected external system (Pipedrive / Gmail / Drive) |
| **Send Email** | Send a Gmail email with optional embedded survey |
| **Add Delay** | Pause the workflow (minutes / hours / days) |
| **AI Call** | Prompt an LLM (Claude Haiku / Sonnet, GPT-4o) and extract typed named outputs |
| **Get Record** | Fetch a record from the tenant's connected internal data system |
| **Create Record** | Create a record in the tenant's connected internal data system |
| **Update Record** | Update a record in the tenant's connected internal data system |

### V1 workflow patterns
- **Outreach** — scheduled or event-driven communication (e.g. CSAT survey, payment reminder, follow-up)
- **Response Capture** — survey submission → fetch record → upsert response

See the PRD §7 for two complete worked examples.

---

## Architecture (locked invariants)

These are decided. Changing one requires an RFC.

### Product shape
- **Users**: human end users sign up on `apps/web`. **No public API, no developer SDK, no service accounts.** The only externally-callable HTTP surfaces are (a) Better Auth's `/api/auth/*`, (b) per-flow webhook trigger URLs at `/hooks/:triggerId`, and (c) public survey render+submit at `/surveys/:id`.
- **Multi-tenant from day one**: Postgres Row-Level Security. Every customer is an organisation; no tenant is special-cased anywhere in code.
- **Versioned everything**: flows, unit packs, SDK. Old flows keep running when a new unit version ships.
- **Event-sourced runs**: `run_events` is the source of truth. `run_steps` is a projection. Worker crash mid-flow → rebuild from events. Replay = re-fold events. Suspended runs (`ctx.sleep`, `ctx.waitFor`) release the worker.

### Stack
- **Language**: Node.js (latest LTS) + TypeScript strict
- **Monorepo**: pnpm + Turborepo
- **Web**: Next.js (App Router) + Tailwind v4 + shadcn/ui + `@xyflow/react` (canvas) + TipTap (rich-text + variable autocomplete) + Monaco + TanStack Query + Zustand
- **API**: Fastify (zod-typed routes + auto-generated OpenAPI), REST **only**, **internal to `apps/web`**. OpenAPI codegens the web's typed client.
- **ORM**: Prisma (exclusively) against **Postgres 17**
- **Queue/cache**: **Valkey 8** on ElastiCache + BullMQ
- **Sandbox**: `isolated-vm` per step
- **Auth**: **Better Auth** with Organization + Passkeys + 2FA + OAuth plugins. Sessions in Postgres, cookie-based. 2FA required for owners. Shared instance in `packages/auth`.
- **Deploy**: **AWS ECS Fargate only**. No Vercel.
- **IaC**: Terraform
- **Cloud**: AWS only

### Safety & security non-negotiables
Part of the definition-of-done for every feature, not a hardening pass:
- Email verification + passkeys + 2FA (required for org owners) in MVP
- RLS on every table + Fastify auth hooks (defense in depth)
- `isolated-vm` sandbox for every step
- SSRF guard with AWS-metadata-IP block on every outbound HTTP from a unit
- KMS envelope encryption for all secrets (`kek_version` rotation)
- Strict CSP, CSRF tokens
- Contract test `no-secret-leak.spec.ts` fails CI on any API response leaking a secret-named field
- AWS WAF in front of ALB; ECS / RDS / Valkey in private subnets only
- Least-privilege IAM per ECS task role
- GitHub Actions via OIDC (no long-lived AWS keys)

### Naming
Units. **Never** "pieces" or "nodes" in code or docs. (The PRD uses "nodes"; the codebase uses "units". The mapping is 1:1.)

---

## Repo layout (target — Phase 0 scaffolds this)

```
wishflow/
├── apps/
│   ├── web/                Next.js builder UI + survey pages
│   ├── api/                Fastify REST API (internal to web)
│   └── worker/             BullMQ workers (engine, scheduler, webhook dispatcher)
├── packages/
│   ├── db/                 Prisma schema, migrations, TenantPrismaService
│   ├── auth/               Better Auth shared instance
│   ├── sdk/                Unit SDK (ctx, types, helpers)
│   ├── units/              All unit packs (gmail, pipedrive, drive, sheets, wishup-internal, ai)
│   ├── units-cli/          Scaffolding CLI for new unit packs
│   ├── shared/             Shared types, errors, schemas
│   ├── config/             Shared eslint, tsconfig, vitest configs
│   └── ui/                 shadcn/ui components + survey builder + variable-aware editors
├── contracts/              Contract test specs (see docs/13-testing.md)
├── docs/
│   ├── PRD-extracted.md
│   └── PRD-gap-analysis.md
├── infra/
│   └── terraform/          AWS infrastructure
├── docker-compose.yml      Local dev: Postgres 17, Valkey 8, MinIO, Mailhog
└── README.md
```

---

## Local development quickstart (after Phase 0 scaffolding)

```bash
# Prerequisites: Node LTS, pnpm, Docker
pnpm install
docker compose up -d              # Postgres 17, Valkey 8, MinIO, Mailhog
pnpm db:migrate                   # Apply Prisma migrations
pnpm db:seed                      # Seed first org + first user
pnpm dev                          # Turbo runs web + api + worker in parallel
```

Then open `http://localhost:3000`.

Required environment is documented in `.env.example` (created by Phase 0). Secrets in real environments come from AWS Secrets Manager.

---

## Test-first discipline

Every feature ships with its contract test written **first**. See `/memories/repo/knowledge/13-testing.md` for the 5 test layers (unit / contract / integration / e2e / chaos) and the 14 named contract specs.

CI gates (in order — earlier failures short-circuit later ones):
1. Lint + format
2. Typecheck
3. Unit tests
4. Contract tests (**mandatory** — `pnpm test:contracts`)
5. Integration tests
6. Build

No feature merges without its contract spec.

---

## Documentation

| File | Purpose |
|---|---|
| [`PRD_Wishup_Workflow_Builder.pdf`](./PRD_Wishup_Workflow_Builder.pdf) | Product requirements (v1.0, May 2026) |
| [`docs/PRD-extracted.md`](./docs/PRD-extracted.md) | Plain-text extract of the PRD |
| [`docs/PRD-gap-analysis.md`](./docs/PRD-gap-analysis.md) | Map of every PRD requirement → architecture element |
| `/memories/repo/knowledge/00-index.md` | Knowledge base index (read this first) |
| `/memories/session/plan.md` | Full implementation plan (phases, decisions, scope) |

---

## License

Proprietary.
