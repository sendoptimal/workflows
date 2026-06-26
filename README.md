# Workflows — Workflow Builder

**Workflows** is a self-hosted, multi-tenant no-code workflow builder — a tool for designing, running, and monitoring automated workflows without writing code. Every customer is an organisation in the same system, isolated from the others; no tenant is special-cased anywhere in the codebase.

## What it does

A workflow is a graph of **units**. You build it visually on a canvas: drop in a trigger, wire up units, configure each one, test it with sample data, and activate it.

When a trigger fires, the engine walks the graph and runs each unit in turn, feeding the resolved outputs of upstream units into the inputs of downstream ones. Every state transition is written to an event log, so a run can be inspected, rebuilt after a crash, or replayed from scratch.

## Core concepts

- **Unit** — a single step in a workflow (send an email, call an API, branch on a condition, pause, prompt an LLM, read/write a record). This is the term used everywhere in code and docs.
- **Flow** — a graph of units plus its trigger. Flows are versioned: old flows keep running unchanged when a new unit version ships.
- **Run** — one execution of a flow. Runs are event-sourced — the event log is the source of truth, and step state is a projection of it. Runs can suspend (on a delay or while waiting for an external event) and release the worker until they resume.
- **Organisation** — a tenant. Data is isolated per organisation with Postgres Row-Level Security.

## Built-in units

| Unit              | Purpose                                                   |
| ----------------- | --------------------------------------------------------- |
| **Trigger**       | Entry point — time-based, event-based, or condition-based |
| **Decision**      | Branch the workflow based on conditions over variables    |
| **API**           | Call a connected external system                          |
| **Send Email**    | Send an email, optionally with an embedded survey         |
| **Add Delay**     | Pause the workflow (minutes / hours / days)               |
| **AI Call**       | Prompt an LLM and extract typed, named outputs            |
| **Get Record**    | Read a record from a connected data system                |
| **Create Record** | Create a record in a connected data system                |
| **Update Record** | Update a record in a connected data system                |

## Architecture

| Area              | Choice                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| **Language**      | Node.js (LTS) + TypeScript (strict)                                                                           |
| **Monorepo**      | pnpm + Turborepo                                                                                              |
| **Web**           | Next.js (App Router), Tailwind v4, shadcn/ui, `@xyflow/react` canvas, TipTap, Monaco, TanStack Query, Zustand |
| **API**           | Fastify — REST only, zod-typed routes, internal to the web app                                                |
| **Database**      | Postgres 17 via Prisma, with Row-Level Security                                                               |
| **Queue / cache** | Valkey 8 + BullMQ                                                                                             |
| **Sandbox**       | `isolated-vm` — every step runs isolated                                                                      |
| **Auth**          | Better Auth — organisations, passkeys, 2FA, OAuth                                                             |
| **Deploy**        | AWS ECS Fargate, provisioned with Terraform                                                                   |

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

## How it fits together

Three deployable apps sit on top of a set of shared packages. The apps never share memory — they talk over HTTP (web → api) and a Redis/Valkey queue (api → worker).

```
                 HTTP (cookie session, /api/* proxy)
   ┌─────────┐  ───────────────────────────────►  ┌─────────┐
   │   web   │                                     │   api   │
   │ Next.js │  ◄───────────────────────────────  │ Fastify │
   └─────────┘            JSON responses           └────┬────┘
   builder UI            (typed from OpenAPI)            │ enqueue run job
                                                         ▼
                                              ┌──────────────────┐
                                              │  Valkey + BullMQ │  (queue)
                                              └────────┬─────────┘
                                                       │ consume
                                                       ▼
                                               ┌───────────────┐
                                               │    worker     │
                                               │  runs engine  │
                                               └───────────────┘
        all three read/write ─►  Postgres (RLS)  ◄─  S3 (large payloads)
```

### The apps

- **`apps/web`** — the Next.js builder UI. It holds no business logic and never touches the database or the queue directly. It calls the API over relative `/api/*` URLs (proxied to the API origin by a Next.js rewrite) so the Better Auth session cookie flows through automatically. Its API client types are generated from the API's OpenAPI doc.
- **`apps/api`** — the Fastify REST API. It is **internal**: the only externally-callable surfaces are Better Auth's `/api/auth/*` and the public webhook ingress at `/hooks/:triggerId`. The API owns all reads and writes (Prisma against Postgres, every request wrapped in a tenant transaction that sets the RLS org/project context), authentication, connection encryption, the OAuth broker, and the unit registry metadata endpoint. **It does not execute flows** — when a run needs to start, it enqueues a job and returns.
- **`apps/worker`** — the process that actually runs flows. It consumes BullMQ queues and executes the engine. One binary, several **roles** selected by `NCB_WORKER_ROLE` so each can scale independently in production:
  - `runs` — drains the run queue and executes flow graphs (CPU-heavy, bursty).
  - `triggers` — the leader-elected scheduler that enqueues runs from cron schedules.
  - `poller` — periodically calls polling triggers' `poll()`, deduplicates, and enqueues a run per new item.
  - `refresher` — a background cron that proactively refreshes OAuth tokens before they expire.
  - `all` — every role in one process (the `pnpm dev` convenience).

### The packages

- **`packages/sdk`** — the public contract for **unit authors**, and the only surface a unit ever sees. It exports `defineUnit` / `defineVersionedUnit` / `defineTrigger` / `defineUnitPack`, the `RunContext` / `Logger` / `SafeFetch` _types_ that the engine implements, and pure helpers (PII markers, idempotency-key derivation, HMAC/Stripe/GitHub signature verification). It deliberately has **no dependency** on the engine, BullMQ, or Prisma — that boundary is what makes "add any integration later" safe and is enforced by a semver contract test.
- **`packages/units-*`** — the **units** themselves, grouped into installable packs (`units-http`, `units-control`, `units-transform`, `units-utils`, `units-pipedrive`, `units-hubspot`, `units-google-sheets`, `units-google-forms`, `units-calendly`, …). Each pack declares its units and triggers via the SDK and is marked with a `keywords: ["ncb-unit-pack"]` tag so it can be discovered at runtime. `packages/units-cli` scaffolds new packs and units.
- **`packages/engine`** — the execution **core**, a pure library with no web framework. It contains the event-sourced executor, the graph walker (branches, loops, paths), the JSONata expression resolver that wires each unit's inputs from upstream outputs, the event `fold` that rebuilds run state from the log, and the BullMQ queue/job definitions shared by both the API (producer) and the worker (consumer). The worker is the only place that drains the queue; the engine is what it runs once it does.
- **Registry** — at boot, the worker (and the API, for metadata) scans installed packs and builds a `(packKey, version, unitKey) → implementation` map. Multiple versions of a pack coexist, and the engine runs the exact version a flow pinned. The API re-exposes this as `/units` so the builder's palette and config forms are generated from schemas, never hand-maintained.
- Supporting packages: **`db`** (Prisma schema, migrations, the tenant-scoped client), **`auth`** (the shared Better Auth instance), **`crypto`** (envelope encryption), **`shared`** (cross-cutting types, errors, zod schemas), **`config`** (shared eslint/tsconfig/vitest), **`ui`** (shadcn-based components).

### How a run flows end to end

1. A trigger fires — a webhook hits `/hooks/:triggerId` on the API, the scheduler/poller role enqueues on a cron or poll, or a user clicks "test run".
2. The originator (API or a worker role) appends the start to the event log and **enqueues a run job** onto BullMQ (Valkey), keyed by a concurrency key (`org:<id>`) so one tenant can't starve others. An idempotency key dedupes duplicate webhook deliveries.
3. The `runs` worker picks up the job and the **engine** walks the flow graph. For each unit it resolves inputs (JSONata over upstream step outputs), loads any required connection, runs the unit's `run(ctx)` inside an `isolated-vm` sandbox, and appends every transition (`started`/`completed`/`failed`/`retried`/`waited`/`resumed`) to `run_events` — the source of truth. `run_steps` is a projection over those events.
4. If a unit calls `ctx.sleep` or `ctx.waitFor`, the engine writes a wait record, releases the worker, and ACKs the job. A timer or an incoming event later enqueues a `resume` job that rebuilds context from the event log and continues. A worker crash recovers the same way — re-fold the events, restart at the last incomplete step.
5. Large payloads spill to S3 (a pointer is kept in the DB); the web UI reads run history and per-step IO back through the API.

### How connections are handled

A _connection_ is a tenant's stored credential for an external system (an API key, basic auth, or an OAuth grant). They are created and used along a strict split: **the API encrypts and stores; the worker decrypts and uses, just-in-time.**

- **Storing** — credentials are written through the API's connection service into `connections` + `connection_versions` using **envelope encryption** (`packages/crypto`, with the KEK from `NCB_KEK`). The API never returns secret values back to the web app — only metadata and status.
- **OAuth** — for OAuth connections the API runs the broker: Authorization Code with PKCE and refresh, one shared callback endpoint, and a state store. The resulting tokens are encrypted and stored like any other credential. The web UI kicks off the flow in a popup and only ever sees connection status.
- **Using** — right before a step runs, the worker's `ConnectionLoader` loads the encrypted blob, decrypts it with the same KEK, and hands a normalised shape to the unit as `ctx.connection`. If an OAuth token is within ~5 minutes of expiry it is refreshed and the new tokens persisted; if a refresh fails because the grant was revoked, the connection is marked `expired` so the UI can surface a re-auth prompt. The `refresher` worker role does the same proactively in the background.
- **Safety** — every outbound HTTP call a unit makes goes through the SDK's `fetch` wrapper, which adds timeouts, retries, and an SSRF guard that blocks private and cloud-metadata IPs by default.

## Repo layout

```
workflows/
├── apps/
│   ├── web/                Next.js builder UI (calls the API; no DB/queue access)
│   ├── api/                Fastify REST API — internal; owns DB, auth, connections
│   └── worker/             Flow executor + scheduler/poller/refresher roles
├── packages/
│   ├── engine/             Execution core: executor, walker, resolver, event store
│   ├── sdk/                Public Unit SDK (defineUnit/Trigger/Pack, ctx types, helpers)
│   ├── units-*/            First-party unit packs (http, control, transform, hubspot, …)
│   ├── units-cli/          Scaffolding CLI for new unit packs
│   ├── db/                 Prisma schema, migrations, tenant-scoped client
│   ├── auth/               Better Auth shared instance
│   ├── crypto/             Envelope encryption for connection credentials
│   ├── shared/             Shared types, errors, zod schemas
│   ├── config/             Shared eslint, tsconfig, vitest configs
│   └── ui/                 shadcn/ui component library
├── contracts/              Contract test specs
├── infra/terraform/        AWS infrastructure
├── docker-compose.yml      Local dev: Postgres, Valkey, MinIO, Mailpit
└── README.md
```

## Local development

```bash
# Prerequisites: Node LTS, pnpm, Docker
pnpm install
docker compose up -d              # Postgres, Valkey, MinIO, Mailpit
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
