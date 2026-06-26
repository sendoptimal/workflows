# Plan: No-Code Workflow Builder (workflows)

A self-hosted, multi-tenant **Zapier alternative — hybrid of Zapier's polished step-by-step UX and Activepieces' open SDK foundation**. Stack: pnpm + Turborepo monorepo, Next.js builder UI, NestJS API, BullMQ workers, Postgres (RLS) + Redis (ElastiCache) + S3, **Prisma** ORM, in-process `isolated-vm` sandbox for executing **units** (our name for pieces). Deploy target: AWS ECS Fargate. MVP ships first-party units only (HTTP, Webhook, Cron, Manual, Branch/Paths, Filter, Loop, Delay, Set/Transform, **Formatter**, LLM) plus a Unit SDK + CLI so new integrations _and_ small utility units (string formatters, date math, hashing, regex, etc.) can be added forever without touching the engine. Everything versioned (flows, units, connections, deployments).

---

## Product DNA (what we take from each)

**From Zapier — the UX layer**

- Dual editing modes: a **linear step-by-step wizard** (Zapier's signature feel — configure step 1, test it, then add step 2) AND a **free-form DAG canvas** (toggle anytime; canvas is the source of truth, the wizard is a guided view over it).
- **Sample-data-driven data picker**: when a user adds a trigger, they click "Pull samples" → the trigger fires once and we store the last N real payloads. Every downstream field then shows a dropdown of upstream fields _with real sample values inline_ — this is what makes mapping feel effortless.
- **Formatter unit** (direct equivalent of "Formatter by Zapier"): text, number, date/time, utilities (lookup tables, line items) — one node, dozens of operations selected via a dropdown.
- **Filter unit** (early-exit, distinct from Branch): "Only continue if…".
- **Paths**: Zapier-style named multi-branch as a first-class node (one node, N labelled outgoing branches), rendered specially on the canvas.
- **App directory**: searchable, categorised palette ("Popular", "Communication", "AI", "Databases", …) with featured units, not a flat list.
- **Polling-trigger dedupe**: every polling trigger declares a `dedupeKey` extractor; engine remembers seen IDs per trigger to avoid double-firing.
- **Task metering** baked into the data model from day one (each step execution = 1 task; billing in post-MVP just turns on the meter).
- **Replay**: any past run can be replayed with original input or edited input.

**From Activepieces — the platform layer**

- Open, self-hostable, single Docker compose to run locally.
- Strict Unit SDK with typed inputs/outputs (zod) — anyone can author a unit pack.
- `isolated-vm` sandbox per step.
- Branching/loops as first-class engine primitives.
- Visual DAG canvas with React Flow.

**Our own**

- Multi-tenant from day one (org → projects → flows; Postgres RLS).
- Versioned everything (flow versions immutable, unit version pinned per flow version, Changesets on packages).
- First-class LLM unit + room for AI agents post-MVP.

---

## How data + AI flow works (the "seamless like Zapier" requirement)

Every unit has a typed JSON-schema **input** and **output**. At edit time the UI knows the output schema of every upstream node, so when the user is configuring a downstream node they get an autocomplete tree of `{{ steps.node_id.output.path }}` references (n8n calls this the "expression editor", Zapier calls it the "data picker"). At run time the engine maintains a `RunContext` keyed by `node_id -> output` and resolves expressions against it before invoking the unit. JSONata is the expression language (n8n uses a similar approach).

The **LLM unit** is just a normal unit with `prompt`, `model`, `temperature`, `responseFormat` inputs. Prompts are templates: `"Summarize this: {{ steps.http_1.output.body }}"`. The unit calls the LLM provider, returns `{ text, usage, raw }`, which the next node references the same way as any other unit's output. Tool-use / agent loops are post-MVP — in MVP an LLM call is one node.

---

## Phases

### Phase 0 — Repo & infra foundation

1. Init pnpm + Turborepo monorepo with `apps/web`, `apps/api`, `apps/worker`, `packages/{db,sdk,units,units-cli,shared,config,ui}`.
2. Tooling: TypeScript strict, ESLint, Prettier, Vitest, Changesets (package versioning), Husky + lint-staged, commitlint.
3. `docker-compose.yml` for local dev: Postgres 16, Redis 7, MinIO (S3-compat), Mailhog. Seed script.
4. GitHub Actions: lint + typecheck + test on PR; build & push images on main; Changesets release workflow.
5. Terraform skeleton in `infra/` for AWS: VPC, RDS Postgres, ElastiCache Redis, S3, ECR, ECS Fargate cluster, ALB, Secrets Manager, CloudWatch logs. (Skeleton only; deploy later.)

### Phase 1 — Data model & auth (parallel with Phase 0 once repo exists)

1. `packages/db` with **Prisma**. Schema:
   - `organizations`, `projects`, `users`, `memberships(user, org, role)`, `roles`, `permissions`
   - `flows`, `flow_versions` (immutable JSON graph snapshot, `status: draft|published`), `flow_deployments` (which version is live per project/env)
   - `connections` (encrypted credential blob via AWS KMS envelope encryption), `connection_versions`, `oauth_clients` (per-unit-pack OAuth app credentials for the connection broker)
   - `runs`, `run_steps` (per-node input/output/log/duration/status, `task_count` for metering), `run_logs` (large logs in S3, pointer in DB)
   - `audit_events` (append-only, partitioned by month, no UPDATE/DELETE grant)
   - `triggers` (webhook URLs, schedules, polling state), `trigger_samples` (last N captured payloads for the data picker), `trigger_dedupe` (seen IDs per polling trigger)
2. Enable Postgres **Row-Level Security**. Prisma doesn't natively set session variables, so:
   - Hand-written SQL migrations alongside Prisma (`prisma migrate` supports custom `.sql` files) define the `ENABLE ROW LEVEL SECURITY` + policy `USING (org_id = current_setting('app.current_org')::uuid)` per tenant table.
   - A `TenantPrismaService` wraps every request in `prisma.$transaction(async tx => { await tx.$executeRawUnsafe("SET LOCAL app.current_org = $1", orgId); return work(tx); })`. All repository code receives `tx`, never the raw client. NestJS request-scoped provider enforces this — calling the bare client outside a tenant tx is a lint-failed pattern.
   - The audit partitioning + the append-only grant revocation are also hand-SQL migrations.
3. Auth in `apps/api` with **Lucia** (sessions in Postgres, cookie-based) — email/password + OAuth (Google/GitHub) in MVP. SAML/OIDC SSO behind a clean `AuthProvider` interface for post-MVP.
4. RBAC: roles = `owner | admin | editor | viewer` at org level, optional project-level overrides. Permissions enforced via NestJS guards (`@RequirePermission('flow:publish')`) AND mirrored in RLS as defense-in-depth.

### Phase 2 — Unit SDK & engine core (the heart — get this right)

1. `packages/sdk` — public package, versioned independently via Changesets:
   - `defineUnit({ key, displayName, category, version, inputs: zodSchema, outputs: zodSchema, auth?: connectionType, run: async (ctx) => output })`
   - `defineTrigger({ key, type: 'webhook'|'schedule'|'manual'|'polling', ... })`
   - `defineUnitPack({ key, displayName, version, units: [...], triggers: [...] })` — a pack groups many small operations under one installable artifact (this is how a single `@ncb/units-utils` package can expose `string.format`, `string.slugify`, `date.add`, `regex.match`, `hash.sha256`, … without one npm package per tiny function).
   - `ctx` exposes: resolved inputs, connection (decrypted), logger, `fetch` wrapper (timeout + retry + SSRF guard), abort signal, `emit` for streaming logs, `kv` (per-flow scratch store).
   - Zero engine internals leak — SDK is the only API a unit author sees. This is what makes "build any integration later" safe.
2. `packages/units/*` — first-party packs, each its own package, each versioned via Changesets:
   - `@ncb/unit-http`, `@ncb/unit-webhook`, `@ncb/unit-schedule`, `@ncb/unit-control` (Branch / **Paths** / **Filter** / Loop / Delay / Merge), `@ncb/unit-transform` (Set / JSONata map / Pick / Rename), `@ncb/unit-formatter` (**Zapier-Formatter equivalent**: text ops, number ops, date/time ops, utilities/lookup, line items — one node with an `operation` dropdown driving conditional input schema), `@ncb/units-utils` (small pure helpers: hashing, regex, encoding, uuid), `@ncb/unit-llm` (OpenAI + Anthropic + Bedrock behind one interface).
   - Heavy integrations later (Slack, Postgres, Gmail, Stripe, …) each get their own package.
   - Engine pins `unitPackKey@version` + `unitKey` per node in the flow version → upgrading a pack never silently breaks live flows; old versions stay loadable as long as the package is in the registry.
3. `packages/units-cli` — `ncb units init <pack>` scaffolds a pack; `ncb units add <name>` adds a unit inside it with input/output zod schemas, a `run` stub, and a Vitest file.
4. **Unit registry & discovery** (`apps/worker/src/registry`):
   - At worker boot, scan installed packages whose `package.json` has `"keywords": ["ncb-unit-pack"]` and import them.
   - Build an in-memory map `(packKey, version, unitKey) -> implementation`. Multiple versions of the same pack can coexist; engine picks the version the flow pinned.
   - API exposes `/units` returning every available unit's metadata (schemas, display info, category, version) so the web builder's palette + expression editor stay generated, never hand-maintained.
   - Hot-reload in dev via `tsx --watch` so adding a unit shows up in the palette without restart.
5. **Engine** (`apps/worker/src/engine`):
   - Graph executor: topological walk of the flow DAG, supports branches (Condition) and loops (Iterator emits child jobs).
   - `RunContext` holds `steps[node_id].output` for expression resolution; expression resolver = JSONata.
   - Each step runs inside `isolated-vm` with CPU + memory + wall-clock limits and no host module access; the SDK provides safe shims (fetch, logger).
   - Retry policy per unit (configurable: max attempts, backoff). Failed-step semantics: stop / continue / route to error branch.
   - Per-step input/output persisted to `run_steps`; large payloads spilled to S3.
6. **Trigger services**:
   - Webhook: `apps/api` exposes `/hooks/:trigger_id`, validates, enqueues a `run` job to BullMQ; on first hits stores payloads into `trigger_samples` for the data picker.
   - Schedule: small leader-elected scheduler in `apps/worker` reads `triggers` table, enqueues on cron.
   - Polling: worker periodically invokes the trigger's `poll()` from the SDK, applies the declared `dedupeKey` extractor against `trigger_dedupe`, and enqueues one run per new item. Sampled payloads also feed `trigger_samples`.
   - Manual: API endpoint `POST /flows/:id/test-run`.
7. **OAuth connection broker** (`apps/api/src/modules/oauth`): generic OAuth2 (PKCE + refresh) + OAuth1a flows driven by metadata each unit pack declares (`authorizeUrl`, `tokenUrl`, `scopes`, `clientId` source). One callback endpoint `/oauth/callback/:provider` handles every integration. Tokens refreshed lazily before each step; failures surface as a re-auth prompt in the UI.

### Phase 3 — API surface

1. NestJS modules: `auth`, `orgs`, `projects`, `flows`, `flow-versions`, `connections`, `runs`, `triggers`, `units` (registry/metadata), `audit`.
2. REST + OpenAPI generated; tRPC optional later for type-safe web↔api. Pick **REST + OpenAPI** for MVP (easier external API, easier customer integrations).
3. Audit middleware: every state-changing handler writes an `audit_event` in the same transaction as the change (no drift). Read endpoints excluded by default; opt-in via decorator.
4. Idempotency keys on `POST /runs` and webhook ingress.
5. Rate limiting per org + per IP via Redis token bucket.

### Phase 4 — Web builder (parallel with Phase 3)

1. Next.js App Router, shadcn/ui, Tailwind, TanStack Query, Zustand for builder state.
2. **Two editing modes over the same flow graph** (canvas is source of truth):
   - **Step-by-step wizard** (Zapier-style default for new users): linear list, each step must be configured + test-run green before the next is added. "Add a step" inserts at end or after a selected node.
   - **Canvas mode** (Activepieces / n8n-style): full React Flow DAG, drag from a left palette, freely wire branches. Toggle between modes is one click; switching never loses data.
3. **App directory palette**: searchable, categorised ("Popular", "AI", "Communication", "Databases", "Developer Tools", "Utilities"), featured units pinned. Metadata comes from the `/units` registry endpoint, so adding a unit pack auto-populates the palette.
4. **Data picker**: every field with an expression input gets a dropdown rendering the live tree of upstream outputs _with sample values from `trigger_samples` and previous test runs inline_. Picking a field inserts a `{{ steps.x.output.y }}` token. Power users fall through to a Monaco JSONata editor with autocomplete from the same schema source.
5. **Test panel**: per-step "Test this step" button (Zapier UX) runs only that node against captured sample data and shows the real output, which then feeds the next step's data picker. Full-flow test-run streams step logs via SSE.
6. **Versioning UI**: draft vs published, diff view, one-click rollback to any prior `flow_version`.
7. **Run history**: list, filter, drill into per-step inputs/outputs/logs, **Replay** button (replay with original input or edit input first), per-run `task_count` shown for future billing transparency.
8. **Connections UI**: create/edit credentials per connection type; OAuth connections kick off the broker flow in a popup; never returns secret values, only metadata + status.
9. **Org/team settings**: members, roles, audit log viewer, API keys, OAuth client overrides (BYO client credentials per integration).

### Phase 5 — Observability, security hardening, deploy

1. OpenTelemetry traces across web → api → worker; metrics to CloudWatch / Prometheus; structured logs (pino) with request_id + run_id + step_id correlation.
2. Sentry for errors (web + api + worker).
3. Secrets: AWS Secrets Manager for service secrets; KMS envelope encryption for user connection credentials (DEK stored encrypted alongside the credential, KEK in KMS).
4. Security pass: CSRF on cookie auth, CSP, dependency audit in CI, container scanning (Trivy), `helmet`, input validation everywhere via Zod, SSRF guard in HTTP unit (block RFC1918 + metadata IPs by default, allowlist override per connection).
5. Build production Docker images for `web`, `api`, `worker`; push to ECR; deploy via Terraform to ECS Fargate behind ALB; Web also deployable to Vercel if preferred (keep image too).
6. DB migrations gated by a one-shot ECS task before service deploy.

### Phase 6 — Post-MVP (do not build now, but design must not block)

- Custom-code unit (JS, then Python via separate Python worker pool).
- Marketplace for community units (loaded as separate npm packages, signed).
- AI agent unit (tool-use loop inside one node).
- SSO (SAML/OIDC), SCIM provisioning.
- Billing (Stripe), usage metering off audit + run tables.
- Per-tenant rate limits / fair-share scheduler.

---

## Relevant files (to be created)

- `apps/web/` — Next.js builder. Key surfaces: `app/(builder)/flows/[id]/edit`, `components/canvas/*` (React Flow), `components/expression-editor/*`, `lib/api.ts`.
- `apps/api/` — NestJS. `src/modules/*` per domain; `src/common/rls.middleware.ts` sets `app.current_org`; `src/common/audit.interceptor.ts`.
- `apps/worker/` — engine + scheduler. `src/engine/executor.ts`, `src/engine/sandbox.ts` (isolated-vm wrapper), `src/scheduler/index.ts`.
- `packages/sdk/` — `defineUnit`, `defineTrigger`, types. **Public API surface — semver strictly.**
- `packages/units/` — one folder per first-party unit; each `package.json` independently versioned via Changesets.
- `packages/units-cli/` — scaffolder.
- `packages/db/` — Drizzle schema + migrations + RLS policies in SQL.
- `packages/shared/` — shared zod schemas, error types, expression resolver.
- `packages/ui/` — shadcn-based component library shared by web.
- `infra/terraform/` — VPC, RDS, ElastiCache, ECS, ALB, S3, KMS, Secrets Manager.
- `.github/workflows/` — `ci.yml`, `release.yml` (Changesets), `deploy.yml`.

---

## Verification

1. `pnpm -w turbo run lint typecheck test build` green at every phase boundary.
2. RLS verified by a test that connects as a different `app.current_org` and asserts zero rows visible cross-tenant for every tenant table.
3. Engine integration test: a flow with HTTP → Branch → (LLM | Set) → Webhook output, asserts correct outputs, retry on 5xx, expression resolution, and that a deliberately CPU-burning unit is killed by the sandbox.
4. Versioning test: publish flow v1, mutate draft to v2, run live traffic on v1, publish v2, rollback to v1 — all without data loss in `runs`.
5. Audit test: every mutating API call produces exactly one `audit_event` row in the same transaction (chaos: kill the API mid-request, assert no orphaned state).
6. Load test (k6) on `POST /hooks/:id`: 1k rps sustained, p95 < 100 ms for enqueue, no Redis backpressure.
7. Local: `docker compose up` then run `pnpm dev` → can sign up, build a 3-node flow, hit its webhook, see run history with per-step IO.
8. Deploy: `terraform apply` to a staging account brings up the full stack; smoke test passes.

---

## Decisions locked

- **Stack**: Node + TS, NestJS API, BullMQ workers, Next.js web.
- **Queue**: Redis (ElastiCache) + BullMQ. SQS rejected for MVP — lacks workflow primitives (delays >15min, priorities, cron, job events). Revisit only if a specific durability gap appears.
- **Tenancy**: shared DB / shared schema / `org_id` + Postgres RLS.
- **Auth**: Lucia self-hosted; SSO post-MVP.
- **Sandbox**: `isolated-vm` in-process; container-per-step rejected for MVP (overkill since no custom code yet, but SDK boundary keeps the door open).
- **Custom code in MVP**: no. First-party units only.
- **Naming**: "units" (not pieces).
- **Deploy**: AWS ECS Fargate; Terraform from day one (skeleton), apply later.
- **Versioning**: Changesets for packages; immutable `flow_versions` for user flows; unit version pinned per flow version.
- **AI in MVP**: one LLM unit (OpenAI + Anthropic + Bedrock providers behind one interface). Agents/embeddings post-MVP.

## Scope excluded from MVP (explicit)

Custom code units, marketplace, billing, SSO/SCIM, AI agents, embeddings/vector store, Python workers, multi-region.

---

## Further considerations

1. **ORM choice**: Drizzle gives you the SQL control needed for RLS policies and partitioned audit tables; Prisma is more ergonomic but fights you on RLS and raw SQL. Recommend Drizzle. (Option A: Drizzle / Option B: Prisma + `$queryRaw` escape hatches.)
2. **API style**: REST + OpenAPI is recommended (external customers can call it, codegen for SDKs is trivial). tRPC is nicer for internal web↔api but locks out external API consumers without a second surface. (Option A: REST only / Option B: REST for public + tRPC for internal.)
3. **Web hosting**: ship a Docker image for `web` so it runs on ECS alongside api/worker (single-cloud, simpler ops). Vercel is faster to deploy but splits your infra. (Option A: ECS / Option B: Vercel / Option C: both, image is canonical.)
