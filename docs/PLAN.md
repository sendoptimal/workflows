# Plan: No-Code Workflow Builder (ncb-w)

> **This file is the canonical, version-controlled plan.** Keep it in sync when decisions change. The agent's session memory mirrors this file but does not replace it.

A self-hosted, multi-tenant **Zapier alternative — hybrid of Zapier's polished step-by-step UX and Activepieces' open SDK foundation**. Stack: pnpm + Turborepo monorepo, Next.js 16 builder UI, **Fastify** API (zod-typed routes + auto OpenAPI), BullMQ workers, Postgres (RLS) + Valkey (Redis OSS fork) + S3, **Prisma 7** ORM, in-process `isolated-vm` sandbox for executing **units** (our name for pieces). Deploy target: AWS ECS Fargate. MVP ships first-party units only (HTTP, Webhook, Cron, Manual, Branch/Paths, Filter, Loop, Delay, Set/Transform, **Formatter**, LLM) plus a Unit SDK + CLI so new integrations _and_ small utility units (string formatters, date math, hashing, regex, etc.) can be added forever without touching the engine. Everything versioned (flows, units, connections, deployments).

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

## Future-readiness invariants (the "don't get stuck post-launch" audit)

These are non-negotiable design choices that are cheap now and expensive to retrofit. They're what separate an MVP that can evolve from one that needs a rewrite at v2.

**Engine durability & evolvability**

1. **Event-sourced runs**: every step transition (`started`, `completed`, `failed`, `retried`, `waited`, `resumed`) is appended to a `run_events` table. `run_steps` becomes a _materialized view_ over events, not the source of truth. Replay = re-fold events. Worker crash mid-flow = rebuild state from events and restart at the last incomplete step. New analytics later = new fold over the same events with no migration. This is the single most important "don't get stuck" decision.
2. **Wait-for-event / suspended runs**: SDK exposes `ctx.waitFor({ eventName, ttl })` and `ctx.sleep(duration)`. The engine persists a `run_waits` row, releases the worker, and resumes when the event arrives or timer fires. Without this, Delay > a few seconds holds a worker; human-approval steps are impossible; webhook callbacks ("wait for Stripe to confirm") need a rewrite later.
3. **Idempotency keys end-to-end**: trigger ingress → enqueue → step execution. `ctx.idempotencyKey = hash(run_id, step_id, attempt)` is exposed to unit authors so they can pass it to external APIs that support it (Stripe, etc.). Prevents double-charges on retry. Webhook ingress dedupes on `Idempotency-Key` header.
4. **Step memoization on replay**: replayed runs reuse prior step outputs by default (Temporal-style) — re-executing a successful "Send Slack message" on replay is a bug, not a feature. Per-step `replayMode: 'reuse' | 're-execute'` toggle.
5. **Flow JSON schema versioning + migrator chain**: every `flow_version` row carries `schemaVersion: int`. A registry of pure functions `migrate_v1_to_v2(graph)` runs on load to bring old flows forward. Without this, the first time you rename a field in the flow shape (you will), thousands of live flows break.
6. **n8n-style multi-version units inside a pack**: a single unit can ship `version: [1, 2, 3]` with version-conditional inputs/outputs and a `defaultVersion`. Flow nodes pin a specific version. This avoids the explosion of "publish a new npm package every time you tweak a unit". Pack-level Changesets handle major breaking releases; intra-pack `version` handles minor evolutions.
7. **Concurrency keys**: every job carries `concurrencyKey` (e.g. `org:${orgId}`, `org:${orgId}:conn:${connId}`). BullMQ enforces per-key limits so one tenant can't starve others and one rate-limited API isn't hammered. Design now, tune limits later.

**Product evolvability** 8. **Outbound webhooks** (`webhook_subscriptions` + delivery worker): customers subscribe to `run.succeeded`, `run.failed`, `connection.expired`, `flow.published`. This is the #1 thing B2B customers ask for once they hit prod. Retrofitting it without an event log is painful; with the event log above, it's a thin projection. 9. **Per-tenant API keys with scopes** (`flow:read`, `run:trigger`, `connection:write`, …): the day we open a public API, this needs to exist. Better Auth's API Keys plugin gives us this for free — installed in MVP, gated off, no UI. Flip when needed. (No external programmatic API in MVP.) 10. **Environments (test/live) per project**: an `env: 'test'|'live'` column on `connections`, `triggers`, `deployments`, `runs`. Stripe-style. Lets users build against test credentials before going live. Cheap if designed in the schema now; very expensive to retrofit because every existing row needs back-classifying. 11. **Runtime unit-pack installation** (designed for, deferred for MVP): the unit registry must support "load a pack the admin installed at runtime from npm" — even if MVP only loads packs at boot. As long as the registry is `(packKey, version) -> impl` and the engine doesn't hard-import packs by symbol, post-MVP "install pack from npm without redeploy" is a few hundred lines, not a rewrite. This is the Activepieces `pieces-source: DB` model. 12. **HTTP unit as universal escape hatch**: must support every auth mode in MVP (basic, bearer, custom header, OAuth2 via broker, AWS Sigv4, custom HMAC signer). This is what lets users unblock themselves on integrations we haven't shipped — turning "we need to wait for the team to build a Foo unit" into "I built it in 5 minutes using HTTP". The single largest lever for "evolve, don't get stuck". 13. **Webhook signature verification helpers in SDK** (`ctx.verifySignature('hmac-sha256', secret, header)`, `ctx.verifyStripeSignature(...)`). New webhook-triggered integrations become 20-line packs. 14. **Generated forms only**: every config UI is derived from the unit's zod schema. Zero hand-built React per unit. This is what scales palette + config to 1000 integrations without UI bloat. 15. **Schema inference for trigger payloads**: when an unknown webhook fires, infer JSON schema from the first N samples and persist it. Makes the data picker work even for arbitrary external services (Zapier does this).

**Operational evolvability** 16. **Feature flags from day one** (self-hosted Unleash or GrowthBook): every risky change ships dark, gradual rollout, per-org enablement. Without this you can't decouple deploy from release. 17. **Expand/contract migrations enforced in CI**: never break the live API in one migration. Add column → deploy code that writes both → backfill → deploy code that reads new → drop old. A CI linter blocks destructive migrations not flagged as two-phase. Zero-downtime deploys are impossible without this discipline. 18. **Graceful worker shutdown**: on SIGTERM, stop pulling new jobs, finish in-flight (or checkpoint to event log + re-enqueue). ECS gives 30s; long steps survive via the event-sourcing above. Without this, every deploy kills user flows mid-run. 19. **SDK contract tests + breaking-change detector in CI**: the Unit SDK is your most stable public API. Any change runs `@arethetypeswrong/cli` + a custom contract suite that loads every shipped unit version against the new SDK and asserts compatibility. Block SDK majors that would break N-2 unit packs.

**Compliance & trust evolvability** 20. **PII field markers in schemas** (`z.string().describe('PII:email')`): the engine knows which fields are sensitive → audit log redaction is automatic, GDPR export filters PII correctly, SOC2 evidence is cheap. Retrofitting PII classification across 100 units is brutal. 21. **Per-org `usage_events`** (org, unit, model, tokens_in, tokens_out, cost_estimate, task_count): the LLM unit and any metered unit writes here. Without this, month-2 LLM bills surprise you and you can't bill customers. 22. **Soft delete + per-org data export/erase endpoints**: GDPR-shaped from day one. `DELETE /orgs/:id` triggers async tombstoning, `GET /orgs/:id/export` produces a zip of flows + runs + audit. Required for any enterprise sale. 23. **Encryption key rotation strategy**: connection credentials use KMS envelope encryption with a `kek_version` column. Rotating the KEK is a backfill, not a re-encrypt-the-world panic.

---

## How data + AI flow works (the "seamless like Zapier" requirement)

Every unit has a typed JSON-schema **input** and **output**. At edit time the UI knows the output schema of every upstream node, so when the user is configuring a downstream node they get an autocomplete tree of `{{ steps.node_id.output.path }}` references (n8n calls this the "expression editor", Zapier calls it the "data picker"). At run time the engine maintains a `RunContext` keyed by `node_id -> output` and resolves expressions against it before invoking the unit. JSONata is the expression language (n8n uses a similar approach).

The **LLM unit** is just a normal unit with `prompt`, `model`, `temperature`, `responseFormat` inputs. Prompts are templates: `"Summarize this: {{ steps.http_1.output.body }}"`. The unit calls the LLM provider, returns `{ text, usage, raw }`, which the next node references the same way as any other unit's output. Tool-use / agent loops are post-MVP — in MVP an LLM call is one node.

---

## Phases

### Phase 0 — Repo & infra foundation ✅ COMPLETE

1. Init pnpm + Turborepo monorepo with `apps/web`, `apps/api`, `apps/worker`, `packages/{db,auth,sdk,units,units-cli,shared,config,ui}`.
2. Tooling: TypeScript 6 strict, ESLint 10, Prettier 3, Vitest 4, Changesets (package versioning), Husky + lint-staged, commitlint.
3. `docker-compose.yml` for local dev: **Postgres 17**, **Valkey 8**, MinIO (S3-compat), **Mailpit** (multi-arch — replaces unmaintained MailHog). Seed script.
4. GitHub Actions: lint + typecheck + test on PR; build & push images on main; Changesets release workflow.
5. Terraform skeleton in `infra/` for AWS: VPC, **RDS Postgres 17**, **ElastiCache Valkey**, S3, ECR, ECS Fargate cluster, ALB, Secrets Manager, CloudWatch logs. (Skeleton only; deploy later.)

### Phase 1 — Data model & auth (parallel with Phase 0 once repo exists)

1. `packages/db` with **Prisma 7** (against Postgres 17). Schema (NCB domain tables only — Better Auth's tables `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`, `apiKey` are generated alongside by Better Auth's Prisma adapter and live in the same database):
   - `projects`, `environments` (one `test` + one `live` per project, used as a tag on connections/triggers/deployments/runs). `organizations` and `memberships` come from Better Auth's Organization plugin — we do NOT redeclare them.
   - `flows`, `flow_versions` (immutable JSON graph snapshot, `schemaVersion: int`, `status: draft|published`), `flow_deployments` (which version is live per project/env)
   - `connections` (encrypted credential blob via AWS KMS envelope encryption with `kek_version`), `connection_versions`, `oauth_clients` (per-unit-pack OAuth app credentials for the connection broker)
   - **`run_events`** (append-only, partitioned by day — every `started|completed|failed|retried|waited|resumed` for every step; SOURCE OF TRUTH for run state)
   - `runs`, `run_steps` (materialized view over `run_events`; per-node input/output/log/duration/status, `task_count`, `concurrency_key`), `run_logs` (large logs in S3, pointer in DB), **`run_waits`** (suspended runs awaiting `eventName` or wakeup time)
   - `audit_events` (append-only, partitioned by month, no UPDATE/DELETE grant)
   - `triggers` (webhook URLs, schedules, polling state), `trigger_samples` (last N captured payloads for the data picker, plus inferred JSON schema), `trigger_dedupe` (seen IDs per polling trigger)
   - **`webhook_subscriptions`** + **`webhook_deliveries`** (outbound event firehose: `run.succeeded`, `run.failed`, `connection.expired`, …)
   - **`usage_events`** (org, unit_pack, unit_key, model?, tokens_in?, tokens_out?, cost_estimate?, task_count — fed by LLM unit and any metered unit; future billing source)
2. Enable Postgres **Row-Level Security**. Prisma doesn't natively set session variables, so:
   - Hand-written SQL migrations alongside Prisma (`prisma migrate` supports custom `.sql` files) define the `ENABLE ROW LEVEL SECURITY` + policy `USING (org_id = current_setting('app.current_org')::uuid)` per tenant table.
   - A `TenantPrismaService` wraps every request in `prisma.$transaction(async tx => { await tx.$executeRawUnsafe("SET LOCAL app.current_org = $1", orgId); return work(tx); })`. All repository code receives `tx`, never the raw client. Fastify `preHandler` hook + AsyncLocalStorage enforces this — calling the bare client outside a tenant tx is a lint-failed pattern.
   - The audit partitioning + the append-only grant revocation are also hand-SQL migrations.
3. Auth in `apps/api` + `apps/web` with **Better Auth** (shared instance via `packages/auth`):
   - **Email + password** + **OAuth** (Google, GitHub, Microsoft) in MVP via core + social providers. Email verification mandatory before first session.
   - **Passkeys (WebAuthn)** ENABLED IN MVP — recommended path on sign-up.
   - **2FA (TOTP)** ENABLED IN MVP — required for users holding the `owner` role.
   - **Organization plugin** provides `organizations`, `members`, `invitations`, roles — we use it as the source of truth for tenancy; our domain tables (`projects`, `flows`, …) reference `organization.id` and RLS keys off the active org from the session.
   - **API Keys plugin**: NOT enabled in MVP (no public API). Plugin stays uninstalled; we don't even expose its routes.
   - **Magic links**: available as a plugin flip post-MVP if we want passwordless email fallback.
   - **SSO (SAML/OIDC)**: plugin available; enabled per-org post-MVP behind a feature flag (no extra code).
   - Prisma adapter generates Better Auth's tables into the same Postgres; sessions live in Postgres, cookie-based.
4. RBAC: roles = `owner | admin | editor | viewer`. Org membership (from Better Auth's Organization plugin) gates org access; **project membership is its own grant table** (`project_members(project_id, user_id, role)`) — a user can be `editor` on Project A and have no row at all for Project B. New projects default to "creator only" until grants are added. Permissions enforced via Fastify route `preHandler` hooks (`requirePermission('flow:publish')`) AND mirrored in RLS as defense-in-depth. RLS key is `(org_id, project_id)` for every project-scoped table; the project tx wraps `SET LOCAL app.current_project` alongside `app.current_org`.

### Phase 2 — Unit SDK & engine core (the heart — get this right)

1. `packages/sdk` — public package, versioned independently via Changesets:
   - `defineUnit({ key, displayName, category, version: number | number[], defaultVersion?, inputs: zodSchema, outputs: zodSchema, auth?: connectionType, run: async (ctx) => output })` — `version` may be an array (n8n light-versioning pattern) with version-conditional schemas; for major rewrites use a versioned-unit folder (n8n full-versioning pattern) wrapped by `defineVersionedUnit({ versions: { 1: ..., 2: ... }, defaultVersion: 2 })`.
   - `defineTrigger({ key, type: 'webhook'|'schedule'|'manual'|'polling', dedupeKey?, sampleSchema?, ... })`
   - `defineUnitPack({ key, displayName, version, units: [...], triggers: [...] })` — packs group many small operations under one installable artifact; required `"keywords": ["ncb-unit-pack"]` in their package.json for runtime discovery.
   - `ctx` exposes: resolved inputs, connection (decrypted, lazy-refreshed via OAuth broker), logger, `fetch` wrapper (timeout + retry + SSRF guard), abort signal, `emit` for streaming logs, `kv` (per-flow scratch store), **`idempotencyKey`** (`hash(run_id, step_id, attempt)` — pass to external APIs), **`waitFor({ eventName, ttl })`** + **`sleep(duration)`** (suspend the run, release the worker), **`verifySignature(scheme, secret, header)`** + named helpers (`verifyStripeSignature`, …), **`recordUsage({ tokensIn?, tokensOut?, cost?, taskCount? })`** (writes to `usage_events`).
   - PII markers on schema fields (`z.string().describe('PII:email')`) propagate to audit log redaction and GDPR export.
   - Zero engine internals leak — SDK is the only API a unit author sees.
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
   - **Event-sourced executor**: every step transition emits a `RunEvent` appended to `run_events` BEFORE the side-effect commits its result; `run_steps` is updated as a projection. Resume after worker crash = rebuild `RunContext` by folding events, restart at the last incomplete step. Replay = re-fold + re-execute (or reuse outputs per `replayMode`).
   - **Suspended runs**: when a step calls `ctx.waitFor` or `ctx.sleep`, the executor writes a `run_waits` row + a `waited` event, releases the worker, and ACKs the job. An incoming event matching `eventName` (or a wakeup-timer worker) enqueues a `resume` job that loads the run and continues. This is how Delay > a few seconds, "wait for webhook callback", and human-approval steps work without holding a worker.
   - **Flow schema migrator**: on load, run registered `migrate_vN_to_vN+1(graph)` functions up to current `schemaVersion`.
   - **Graph walker**: topological walk supports branches (Condition / Paths / Filter) and loops (Iterator emits child jobs that fan-in via the event log).
   - `RunContext` holds `steps[node_id].output` for expression resolution; expression resolver = JSONata.
   - Each step runs inside `isolated-vm` with CPU + memory + wall-clock limits and no host module access; the SDK provides safe shims (fetch, logger).
   - Retry policy per unit (configurable: max attempts, backoff). Failed-step semantics: stop / continue / route to error branch.
   - **Concurrency keys** on every job (`org:${orgId}`, optionally `:conn:${connId}`); BullMQ group concurrency prevents one tenant from starving others.
   - **Step memoization on replay**: successful prior outputs reused unless step opts out.
   - Per-step input/output persisted to `run_steps`; large payloads spilled to S3.
6. **Trigger services**:
   - Webhook: `apps/api` exposes `/hooks/:trigger_id`, validates, enqueues a `run` job to BullMQ; on first hits stores payloads into `trigger_samples` for the data picker.
   - Schedule: small leader-elected scheduler in `apps/worker` reads `triggers` table, enqueues on cron.
   - Polling: worker periodically invokes the trigger's `poll()` from the SDK, applies the declared `dedupeKey` extractor against `trigger_dedupe`, and enqueues one run per new item. Sampled payloads also feed `trigger_samples`.
   - Manual: API endpoint `POST /flows/:id/test-run`.
7. **OAuth connection broker** (`apps/api/src/modules/oauth`): generic OAuth2 (PKCE + refresh) + OAuth1a flows driven by metadata each unit pack declares (`authorizeUrl`, `tokenUrl`, `scopes`, `clientId` source). One callback endpoint `/oauth/callback/:provider` handles every integration. Tokens refreshed lazily before each step; failures surface as a re-auth prompt in the UI.

### Phase 3 — API surface (INTERNAL — consumed only by `apps/web`)

1. **Fastify** plugins/routes per domain: `auth` (mounts Better Auth's HTTP handler at `/api/auth/*`), `orgs` (thin layer over Better Auth Organization plugin), `projects`, `environments`, `flows`, `flow-versions`, `connections`, `runs`, `triggers`, `units` (registry/metadata), `audit`, **`webhooks`** (outbound subscriptions + delivery worker), **`exports`** (per-org GDPR-shaped data export/erase), **`hooks`** (the public webhook trigger ingress at `/hooks/:triggerId` — this is the ONE externally-callable surface besides Better Auth's auth routes).
2. REST + OpenAPI auto-generated via `@fastify/swagger` + `fastify-type-provider-zod` (one zod schema = route validation + response serialisation + OpenAPI doc + TS types — no duplication). The OpenAPI doc is consumed by `apps/web` via codegen (`openapi-typescript` → typed `fetch` client). Not published as a customer SDK in MVP.
3. Audit hook: every state-changing route writes an `audit_event` in the same transaction as the change (no drift), enforced via a Fastify `onResponse` hook keyed off a route option. Read endpoints excluded by default; opt-in via route config.
4. Idempotency keys on `POST /runs` and webhook ingress (`Idempotency-Key` header). Outbound webhook deliveries dedupe on delivery_id.
5. Rate limiting per org + per IP via `@fastify/rate-limit` backed by Valkey. (Per-API-key bucket deferred with API keys themselves.)
6. **HTTP unit must support every auth scheme** (basic, bearer, custom header, OAuth2 via broker, AWS Sigv4, custom HMAC signer) — primary escape hatch for users to build any integration before we ship a first-party pack.

### Phase 4 — Web builder (parallel with Phase 3)

1. Next.js 16 (App Router, Turbopack), shadcn/ui, **Tailwind v4**, TanStack Query, Zustand for builder state, **@xyflow/react** (the rebranded React Flow) for the canvas, Monaco editor for the JSONata expression editor.
2. **Two editing modes over the same flow graph** (canvas is source of truth):
   - **Step-by-step wizard** (Zapier-style default for new users): linear list, each step must be configured + test-run green before the next is added. "Add a step" inserts at end or after a selected node.
   - **Canvas mode** (Activepieces / n8n-style): full React Flow DAG, drag from a left palette, freely wire branches. Toggle between modes is one click; switching never loses data.
3. **Environment switcher** (test/live) in the project header — flips connections/triggers/deployments context.
4. **App directory palette**: searchable, categorised ("Popular", "AI", "Communication", "Databases", "Developer Tools", "Utilities"), featured units pinned. Metadata comes from the `/units` registry endpoint, so adding a unit pack auto-populates the palette.
5. **Generated forms only**: every config UI is auto-derived from the unit's zod schema via a single `<SchemaForm />` component (with conditional-field support keyed off other fields' values). No hand-built React per unit.
6. **Data picker**: every field with an expression input gets a dropdown rendering the live tree of upstream outputs _with sample values from `trigger_samples` and previous test runs inline_. Picking a field inserts a `{{ steps.x.output.y }}` token. Power users fall through to a Monaco JSONata editor with autocomplete from the same schema source. Inferred schemas (for arbitrary webhooks) work the same way.
7. **Test panel**: per-step "Test this step" button (Zapier UX) runs only that node against captured sample data and shows the real output, which then feeds the next step's data picker. Full-flow test-run streams step events via SSE (sourced from `run_events`).
8. **Versioning UI**: draft vs published, diff view, one-click rollback to any prior `flow_version`.
9. **Run history**: list, filter, drill into per-step inputs/outputs/logs, **Replay** button (replay with original input or edit input first; reuse-outputs vs re-execute toggle), per-run `task_count` shown for future billing transparency. Suspended runs show their `waitFor` state and ETA.
10. **Connections UI**: create/edit credentials per connection type; OAuth connections kick off the broker flow in a popup; never returns secret values, only metadata + status. Auto-detected expired tokens surface a re-auth banner.
11. **Org/team settings**: members, roles, audit log viewer, **outbound webhook subscriptions**, **data export/erase** buttons, OAuth client overrides (BYO client credentials per integration). (No API key issuance UI in MVP — API is internal-only.)

### Phase 5 — Observability, security hardening, deploy

1. OpenTelemetry traces across web → api → worker; metrics to CloudWatch / Prometheus; structured logs (pino) with request_id + run_id + step_id correlation.
2. **SLO dashboards from day one**: run success %, p95 step latency, queue depth per concurrency-key, outbound webhook delivery p99, OAuth refresh failure rate, web→api p95 latency. Synthetic monitor flow that runs every minute and alerts on failure.
3. Sentry for errors (web + api + worker).
4. Secrets: AWS Secrets Manager for service secrets; KMS envelope encryption (`kek_version`-tagged) for user connection credentials. Documented KEK rotation runbook.
5. **Feature flags self-hosted (Unleash)**: every risky change ships dark, gradual rollout, per-org enablement. SDK in web + api + worker.
6. **Expand/contract migration linter** in CI: blocks destructive Prisma migrations not flagged with a two-phase plan; ensures zero-downtime deploys.
7. **Graceful worker shutdown**: SIGTERM handler stops pulling new jobs, finishes in-flight up to the ECS grace window, checkpoints longer steps via `run_events` + re-enqueues a resume. No deploy kills a user flow mid-run.
8. **SDK contract tests in CI**: `@arethetypeswrong/cli` + a suite that loads every published unit pack against the proposed SDK and asserts compatibility. SDK majors blocked if they break N-2 packs.
9. Security pass: CSRF on cookie auth, CSP, dependency audit, container scanning (Trivy), `@fastify/helmet`, input validation everywhere via Zod, SSRF guard in HTTP unit (block RFC1918 + metadata IPs by default, allowlist override per connection), per-field PII redaction in audit logs.
10. Build production Docker images for `web`, `api`, `worker`; push to ECR; deploy via Terraform to ECS Fargate behind ALB.
11. DB migrations gated by a one-shot ECS task before service deploy (expand-phase migrations only on the pre-deploy task; contract-phase as a separate later task after code has been live N days).

### Phase 6 — Post-MVP (do not build now, but design must not block)

- Custom-code unit (JS, then Python via separate Python worker pool).
- Marketplace for community units (loaded as separate npm packages, signed).
- AI agent unit (tool-use loop inside one node).
- SSO (SAML/OIDC), SCIM provisioning.
- Billing (Stripe), usage metering off audit + run tables.
- Per-tenant rate limits / fair-share scheduler.

---

## Relevant files (to be created)

- `apps/web/` — Next.js builder. Key surfaces: `app/(builder)/flows/[id]/edit`, `components/canvas/*` (@xyflow/react), `components/expression-editor/*` (Monaco), `lib/api.ts` (typed REST client codegen'd from OpenAPI), `lib/auth-client.ts` (Better Auth client).
- `apps/api/` — **Fastify**. `src/plugins/*` (auth, tenant, audit, rate-limit), `src/routes/*` per domain, `src/lib/tenant-prisma.ts` enforces per-request `SET LOCAL app.current_org` inside a tx via AsyncLocalStorage; `src/plugins/audit.ts`; `src/routes/auth/better-auth.ts` mounts Better Auth's HTTP handler.
- `apps/worker/` — engine + scheduler. `src/engine/executor.ts`, `src/engine/sandbox.ts` (isolated-vm wrapper), `src/scheduler/index.ts`.
- `packages/auth/` — single Better Auth instance + plugin config (Organization, API Keys, OAuth providers, optional SSO/Passkeys/2FA). Shared by web and api so session + permission checks are identical on both sides.
- `packages/sdk/` — `defineUnit`, `defineTrigger`, types. **Public API surface — semver strictly.**
- `packages/units/` — one folder per first-party unit; each `package.json` independently versioned via Changesets.
- `packages/units-cli/` — scaffolder.
- `packages/db/` — Prisma 7 multi-file schema (`prisma/schema.prisma` holds generator + datasource only; `prisma/models/*.prisma` holds models) + `prisma.config.ts` (Prisma 7 requires the DB URL here, NOT in schema.prisma) + hand-SQL migrations (RLS policies, partitioned `audit_events`/`run_events`, append-only grant revocation). `TenantPrismaService` provided here.
- `packages/shared/` — shared zod schemas, error types, expression resolver.
- `packages/ui/` — shadcn-based component library shared by web (Tailwind v4).
- `infra/terraform/` — VPC, RDS Postgres 17, ElastiCache Valkey, ECS, ALB, S3, KMS, Secrets Manager.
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
9. **Event-sourcing test**: kill the worker mid-flow with `kill -9`; on restart, the run resumes at the last incomplete step using `run_events`, no duplicate side-effects (verified via memoization on a `steps.send_email` invocation counter).
10. **Suspended-run test**: a flow with `ctx.sleep(2h)` releases the worker (verified by worker idle metric) and resumes after the wakeup-timer fires; a flow with `ctx.waitFor({eventName:'approval'})` resumes when the event arrives.
11. **Schema migration test**: load a `flow_version` with `schemaVersion=1`, ensure `migrate_v1_to_v2` runs and produces a valid v2 graph that the engine executes identically.
12. **Multi-version unit test**: pack ships v1+v2 of `slack.send`; two flows pinned to different versions both execute with their own schemas.
13. **Idempotency test**: replay a "Stripe charge" step twice with the same `idempotencyKey`; the mock asserts only one underlying call.
14. **Concurrency-key test**: 100 jobs for org A and 10 for org B; org B's p95 latency unaffected by org A's backlog.
15. **Outbound webhook test**: subscribe to `run.succeeded`, run a flow, assert a delivery is dispatched with the correct payload and retries on receiver 5xx with exponential backoff.
16. **GDPR test**: `GET /orgs/:id/export` produces a zip with flows/runs/audit; `DELETE /orgs/:id` tombstones the org and subsequent reads return 404.
17. **Graceful shutdown test**: send SIGTERM to a worker mid-step; the step checkpoints to `run_events` and a sibling worker resumes it. No deploy-induced flow failures in load test.
18. **SDK breaking-change test**: CI runs `@arethetypeswrong/cli` + loads every published unit pack against the candidate SDK; PR blocked if any pack fails.

---

## Decisions locked

- **Stack**: Node 22 + TS 6, **Fastify** API (zod-typed routes, auto-OpenAPI), BullMQ workers, Next.js 16 web.
- **Queue/cache**: **Valkey on ElastiCache** + BullMQ. Valkey is the OSS fork of Redis after the 2024 SSPL relicense; BullMQ-compatible, ~20% cheaper on AWS. SQS rejected for MVP — lacks workflow primitives (delays >15min, priorities, cron, job events).
- **Database**: **Postgres 17** on RDS (improved partitioning + logical replication; required for our `run_events`/`audit_events` partitioned tables).
- **Tenancy**: shared DB / shared schema / `org_id` + Postgres RLS.
- **Auth**: **Better Auth** (TypeScript-native; Organization plugin for multi-tenancy primitives; API Keys plugin with scopes; OAuth + SSO/SAML/OIDC + passkeys via plugins; Prisma adapter; same instance used by Next.js web and Fastify api). Replaces Lucia (deprecated 2025). Sessions in Postgres, cookie-based.
- **Sandbox**: `isolated-vm` in-process; container-per-step rejected for MVP (overkill since no custom code yet, but SDK boundary keeps the door open).
- **Custom code in MVP**: no. First-party units only.
- **Naming**: "units" (not pieces).
- **Deploy**: AWS ECS Fargate; Terraform from day one (skeleton), apply later.
- **Versioning**: Changesets for packages; immutable `flow_versions` for user flows; unit version pinned per flow version.
- **ORM**: **Prisma 7**. Multi-file schema split (`prisma/schema.prisma` for generator+datasource; `prisma/models/*.prisma` for models); Prisma 7 BREAKING: `url = env(...)` no longer allowed in schema.prisma — connection URL must live in `prisma.config.ts` and gets passed to PrismaClient via the constructor (`adapter` or `accelerateUrl`). New generator `provider = "prisma-client"` (replaces `prisma-client-js`); import path is `./generated/client`. RLS handled via `TenantPrismaService` wrapping every request in a tx that runs `SET LOCAL app.current_org = $1`; partitioning + grant revocation done via hand-written SQL migrations alongside `prisma migrate`.
- **AI in MVP**: one LLM unit (OpenAI + Anthropic + Bedrock providers behind one interface). Agents/embeddings post-MVP.
- **API style**: **REST + OpenAPI only**, INTERNAL TO `apps/web`. **There is no public/developer API.** NCB is a no-code product for human end users on our website; the entire user surface is `apps/web`. OpenAPI exists to codegen the web's typed client and lock the web↔api contract. tRPC rejected: Fastify + `fastify-type-provider-zod` gives us end-to-end type safety AND a standards-compliant OpenAPI doc from one schema definition — better than tRPC for our case because the doc is real and the boundary is explicit.
- **External programmatic surfaces** (NOT developer APIs — user-configured endpoints): (a) per-flow webhook trigger URLs at `POST /hooks/:triggerId` with unguessable IDs and optional HMAC signature verification, (b) outbound webhook deliveries from NCB to user-configured URLs. These exist because every workflow product needs them; they are not "our API".
- **User model**: every end user is a human signing up on `apps/web`. No service accounts, no developer SDK, no API documentation for customers in MVP.
- **Web hosting**: **AWS ECS Fargate Docker image only**. No Vercel. Single-cloud ops; web/api/worker all live in the same VPC behind one ALB.
- **Run state model**: **event-sourced** — `run_events` is the source of truth, `run_steps` is a projection. Enables crash recovery, suspended runs, outbound webhooks, replay, and new analytics without migration.
- **Suspended runs**: `ctx.waitFor` + `ctx.sleep` release the worker; resumed via event arrival or wakeup-timer worker. Mandatory for Delay > seconds, human-approval, and async webhook callbacks.
- **Unit versioning**: combine **pack-level Changesets** (major releases of a whole pack) with **n8n-style multi-version units inside a pack** (`version: [1,2,3]` light versioning; `defineVersionedUnit` for full rewrites). Flow nodes pin a specific (pack-version, unit-version) pair.
- **Outbound webhooks**: in MVP API surface (`webhook_subscriptions` + delivery worker). Thin projection over the event log.
- **API keys**: **NOT in MVP.** Better Auth's API Keys plugin stays available and ungated; we'll enable it the day we open a public API. No issuance UI, no scoped tokens in MVP.
- **Environments**: `test`/`live` per project in the MVP **data model** (column on connections/triggers/deployments/runs). UI switcher in MVP web; full feature parity (e.g. promotion flows) post-MVP.
- **Feature flags**: self-hosted **Unleash** from day one.
- **Runtime unit-pack installation from npm**: **post-MVP**, but the registry is designed `(packKey, version) -> impl` so it requires no rewrite to enable.
- **Idempotency keys**: end-to-end (trigger → enqueue → step → external API) via `ctx.idempotencyKey`.
- **Concurrency keys**: every job tagged; per-org and per-connection limits enforced via BullMQ group concurrency.
- **Expand/contract migrations**: enforced by CI linter; no destructive change in one deploy.
- **PII markers** in unit schemas (`describe('PII:...')`): drive audit redaction + GDPR export automatically.
- **GDPR endpoints**: `GET /orgs/:id/export` + `DELETE /orgs/:id` (soft-delete + async tombstone) in MVP.

## Safety & Security non-negotiables (load-bearing)

These are not "Phase 5 hardening" — they ship from day one, gated in CI, and tested in `contracts/`. Treat as part of the definition-of-done for any feature.

**Identity & sessions**

- **Email verification mandatory** before the first session can be created (Better Auth enforces).
- **Passkeys (WebAuthn)** enabled in MVP via Better Auth plugin — passwordless is the recommended path on the sign-up page.
- **2FA (TOTP)** available for every user; **required for users holding `owner` role** at org level (enforced at session validation).
- **Brute-force protection** on email/password sign-in via Better Auth's built-in rate limit + Valkey-backed lockout (5 fails → exponential backoff).
- **Sessions**: 7-day rolling, rotated on privilege elevation, cookies are `httpOnly` + `sameSite=lax` + `secure`. Hard cap 30 days.
- **Account recovery**: email-based, time-limited tokens (15 min), one-shot, with full audit trail.

**Tenancy isolation (defense in depth)**

- **Postgres RLS** on every domain table — already locked above.
- **Fastify `preHandler` hooks** mirror the same permission set in app code (`requirePermission('flow:publish')`).
- **Contract test `contracts/rls.spec.ts`** runs parametrically across every RLS-protected table on every PR.
- **No raw Prisma client** outside `TenantPrismaService` — enforced by ESLint custom rule + grep-based CI check.

**Code execution safety**

- **`isolated-vm` per step** with CPU + memory + wall-clock limits; no host module access; SDK `ctx` is the only outbound surface.
- **No custom code units in MVP** — eliminates the entire untrusted-code threat class until we have container-per-step ready.
- **Container scanning** (Trivy) on every image build; block-merge on critical CVEs.

**Network safety**

- **SSRF guard** in the HTTP unit + all `ctx.fetch` calls: blocks RFC1918, link-local, loopback, AWS metadata IP (`169.254.169.254`), `.internal` DNS, and CGNAT ranges by default. Allowlist override only via connection config and writes an audit_event.
- **Outbound DNS resolution pinned** through a hardened resolver to prevent DNS rebinding.
- **Private subnets only** for ECS/RDS/Valkey; ALB the only public-facing component.
- **AWS WAF** in front of ALB with managed rule sets (AWS Core Rule Set + AWS Known Bad Inputs + AWS Bot Control).
- **TLS 1.3** end-to-end externally; internal AWS service traffic over VPC endpoints (no traversal of public internet).

**Secrets & data at rest**

- **AWS Secrets Manager** for service secrets (DB creds, KMS aliases, Better Auth signing key, OAuth client secrets).
- **AWS KMS envelope encryption** for user connection credentials, with `kek_version` column for rotation backfill. Documented KEK rotation runbook.
- **Encryption at rest**: RDS (KMS), ElastiCache Valkey (KMS), S3 buckets (SSE-KMS), EBS volumes (KMS) — all default-on via Terraform.
- **Backups**: RDS Point-In-Time Recovery enabled (35-day window); automated daily snapshots; tested quarterly via runbook.

**Web safety**

- **CSP**: strict — `default-src 'self'`, no `unsafe-inline`, hashed scripts only. Reported violations go to Sentry.
- **CSRF tokens** on every state-changing request (Better Auth + `@fastify/csrf-protection`).
- **All input** validated at the boundary with zod (via `fastify-type-provider-zod` route schemas); never trust client-supplied IDs without RLS scoping.
- **No secret ever returned** in any API response — enforced by a contract test (`contracts/no-secret-leak.spec.ts`) that scans every OpenAPI response schema for forbidden field names (`password`, `secret`, `accessToken`, `clientSecret`, `apiKey`, `credentials.value`, …).

**PII & audit**

- **PII markers** on unit schemas (`z.string().describe('PII:email')`) — audit log redacts automatically, GDPR export includes the values (org owns its data).
- **Audit-or-die**: every mutating handler writes an `audit_event` in the same DB tx as the change — see `contracts/audit.spec.ts`.
- **Append-only audit log**: monthly partitions; UPDATE/DELETE grants revoked at migration time.

**Webhook safety**

- **Inbound trigger URLs** use 256-bit random IDs (unguessable); optional HMAC signature verification (`X-NCB-Signature`) when the user enables it; `Idempotency-Key` dedupe via Valkey.
- **Outbound webhook deliveries** signed with HMAC-SHA256 over the body using a per-subscription secret; retried with exponential backoff; dead-lettered after N attempts; UI surfaces delivery health.

**Supply chain**

- **Dependency scanning**: GitHub Dependabot + `pnpm audit` in CI; block-merge on high CVEs in production deps.
- **SAST**: Semgrep ruleset in CI (own rules + p/owasp-top-ten).
- **Secret scanning**: gitleaks in CI; pre-commit hook for developers.
- **Container scanning**: Trivy on every image; ECR image scanning enabled.
- **SBOM**: generated per image build, archived with the release.
- **Lockfile-only installs** in CI; `pnpm install --frozen-lockfile`.

**IAM & infra**

- **One IAM task role per ECS service** (web, api, worker) with least-privilege policies — generated from Terraform, reviewed in PR.
- **No long-lived AWS credentials** anywhere; ECS task roles only.
- **GitHub Actions ↔ AWS** via OIDC federation, no static keys.

**Operational safety**

- **Expand/contract migrations** enforced by CI linter (already in Phase 5) — no destructive changes deploy in one step.
- **Graceful worker shutdown** on SIGTERM checkpointing to `run_events` (already in Phase 5).
- **Feature flags** (Unleash) for every risky change — deploy ≠ release.
- **Threat model document** at `docs/security/threat-model.md`, reviewed quarterly.
- **Penetration test** before public launch; annual thereafter.
- **Security disclosure policy** + `security.txt` published from day one.

## Scope excluded from MVP (explicit)

Custom code units, marketplace, billing, **public/customer-facing REST API**, **API key issuance UI** (Better Auth plugin pre-installed, gated off), SSO/SCIM, AI agents, embeddings/vector store, Python workers, multi-region, runtime npm-install of unit packs (registry is ready, UI/flow deferred), full env-promotion flows (data model ready), SCIM.

---

## Phase 0 verification snapshot (2 Jun 2026)

Locked-in tool versions (all verified latest at this date):

| Layer                       | Version                                                                                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node                        | ≥22.13 (engines pinned)                                                                                                                                                |
| pnpm                        | 10.18                                                                                                                                                                  |
| Turborepo                   | 2.9                                                                                                                                                                    |
| TypeScript                  | 6.0                                                                                                                                                                    |
| ESLint                      | 10 (+ typescript-eslint 8.60 + @eslint/js 10.0.1)                                                                                                                      |
| Vitest                      | 4 (workspace config MUST be `vitest.config.ts` with `test.projects` — `vitest.workspace.ts` no longer auto-loaded)                                                     |
| Prettier                    | 3.8 · Husky 9 · lint-staged 17 · Changesets 2.31 · commitlint 21                                                                                                       |
| Next.js                     | 16.2 (`typedRoutes` is top-level now, not under experimental; engines require Node ^20.19 \|\| ^22.13 \|\| >=24)                                                       |
| React                       | 19.2                                                                                                                                                                   |
| Tailwind                    | 4 (stable) + `@tailwindcss/postcss`                                                                                                                                    |
| Fastify                     | 5.8 (+ `@fastify/swagger` 9, `@fastify/swagger-ui` 5, `@fastify/cors` 11, `@fastify/helmet` 13, `@fastify/rate-limit` 10, `@fastify/cookie` 11, `@fastify/sensible` 6) |
| `fastify-type-provider-zod` | 6.1 (requires zod ≥4.1.5)                                                                                                                                              |
| Pino                        | 10 (+ pino-pretty 13 in dev)                                                                                                                                           |
| Prisma                      | 7.8 — see breaking changes below                                                                                                                                       |
| Better Auth                 | 1.6.13                                                                                                                                                                 |
| BullMQ                      | 5.78 · ioredis 5                                                                                                                                                       |
| Zod                         | 4.4                                                                                                                                                                    |
| @xyflow/react               | 12                                                                                                                                                                     |
| @tanstack/react-query       | 5                                                                                                                                                                      |
| zustand                     | 5                                                                                                                                                                      |
| tsx                         | 4.22                                                                                                                                                                   |

**Prisma 7 breaking changes (load-bearing):**

- `url = env(...)` is NO LONGER allowed in `schema.prisma`. The connection URL must live ONLY in `prisma.config.ts` (`datasource.url`) and gets passed to `PrismaClient` at construction via `adapter` or `accelerateUrl`.
- The new generator is `provider = "prisma-client"` (replaces `prisma-client-js`), `output` is REQUIRED. Generated import path becomes `./generated/client`.
- Multi-file schemas are stable: `prisma.config.ts` with `schema: 'prisma'`; main `prisma/schema.prisma` holds only generator + datasource; models live in `prisma/models/*.prisma`. Migrations remain in `prisma/migrations`.
- `prisma.config.ts` should read the URL via `process.env.DATABASE_URL ?? ''` (NOT the `env()` helper) so `prisma validate/generate` work without DATABASE_URL set.

**TypeScript 6 gotchas (encountered):**

- `Error.cause` requires the `override` modifier on subclass properties.
- `tsconfig.json` for any Node-targeted package needs `"types": ["node"]` to resolve `console`/`process` globals under NodeNext.

**ESLint 10 gotchas:**

- `@eslint/js` is on its own cadence — latest is `10.0.1`, not `10.4.x`.
- typescript-eslint 8.60 supports TypeScript up to <6.1.
- Override required for contract stub files: `{ files: ['**/*.{spec,test}.ts'], rules: { '@typescript-eslint/no-empty-function': 'off' } }`.

**Next.js 16 gotchas:**

- `typedRoutes: true` is top-level, not under `experimental`.
- In a pnpm monorepo, set `turbopack.root` to the monorepo root in `next.config.ts` to silence the multi-lockfile false positive.
- Tailwind 4 requires the separate `@tailwindcss/postcss` plugin in `postcss.config.mjs`.

**pnpm gotchas:**

- Root `package.json` needs `pnpm.peerDependencyRules.ignoreMissing` listing Better Auth's optional peers (vue, svelte, solid-js, mysql2, pg, mongodb, drizzle-{orm,kit}, better-sqlite3, @lynx-js/react, @tanstack/{react,solid}-start, @fastify/static, babel-plugin-react-compiler, @opentelemetry/api, @playwright/test, sass) to suppress install noise.

**Docker compose for local dev (Apple Silicon-aware):**

- All four images (postgres:17-alpine, valkey/valkey:8-alpine, minio/minio, **axllent/mailpit**) are multi-arch — Docker Desktop pulls `linux/arm64` automatically on M-series Macs.
- MailHog was swapped for **Mailpit** because mailhog/mailhog is unmaintained and ships amd64-only (would run under QEMU emulation on Apple Silicon).

**CI gate order (enforced):**
`install → (lint || typecheck || test-unit) → test-contracts → build`. `test-contracts` blocks merge; today all 16 contract files are `describe.skip` stubs (32 skipped tests) — every Phase 1+ feature un-skips the relevant one as part of its definition-of-done.

**Phase 0 verification matrix (all green at lock time):**

| Command                          | Result                                             |
| -------------------------------- | -------------------------------------------------- |
| `pnpm install`                   | clean                                              |
| `pnpm typecheck`                 | 19/19                                              |
| `pnpm lint`                      | 19/19, 0 warnings                                  |
| `pnpm build`                     | 11/11 (web via Turbopack ~3s)                      |
| `pnpm test:contracts`            | 16 files / 32 tests skipped (expected — all stubs) |
| `npx prisma validate` + `format` | ✓ "schemas at prisma are valid"                    |
| `docker compose up -d`           | deferred (verify locally before Phase 1)           |

---

## Further considerations

_All previously open items are locked above. New ambiguities surfacing during build go here._
