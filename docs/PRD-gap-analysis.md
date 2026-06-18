# PRD Gap Analysis — Wishup Workflow Builder v1.0

**PRD source**: [PRD_Wishup_Workflow_Builder.pdf](../PRD_Wishup_Workflow_Builder.pdf) (extracted: [docs/PRD-extracted.md](./PRD-extracted.md))
**Architecture source**: `/memories/repo/knowledge/00-index.md` + `/memories/session/plan.md`
**Verdict**: Every PRD requirement is buildable on the locked architecture. **No locked invariant changes.** All deltas are additions inside existing patterns.

---

## Legend

- ✅ Covered — architecture already specifies how to build it
- ➕ Additive — requires new code inside an existing pattern (no architectural change)
- ⚠️ Clarify — small spec detail to lock before implementation

---

## §2 Solution shape

| PRD                                            | Status | Built by                                                         |
| ---------------------------------------------- | ------ | ---------------------------------------------------------------- |
| Visual node-based builder                      | ✅     | `apps/web` + `@xyflow/react` canvas (Phase 4)                    |
| Two patterns: Outreach + Response Capture      | ✅     | Both expressible with the 9 units; no engine change              |
| Test data + per-node preview before going live | ✅     | Event-sourced runs replay trivially; sandbox mode flag on engine |

## §4 Core concepts

| PRD                                             | Status | Built by                                                                                                                     |
| ----------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Workflow with states Draft / Active             | ➕     | Extend `flows.status` enum to `draft \| active \| paused \| error` (PRD adds Paused + Error in §E1-T4)                       |
| Node = unit of work with type + config + output | ✅     | Units registry + JSON-schema config (Phase 2)                                                                                |
| Variable `{{name}}` flat namespace              | ➕     | Thin compile-time mapper: `{{customer_email}}` → JSONata `$steps.<trigger_id>.output.customer_email`. Resolver stays JSONata |
| Branch = path created by Decision Node          | ✅     | Engine branches are a first-class primitive (Phase 2)                                                                        |
| Test Mode                                       | ✅     | Sandbox flag on engine + `RUN_MODE=test` → all side-effecting units short-circuit to preview                                 |

## §5 Node specifications

### Node 1 — Trigger (3 sub-types)

| Sub-type                                                  | Status | Built by                                                                                          |
| --------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------- |
| Time-based                                                | ✅     | Scheduler unit (BullMQ repeatable jobs) + customer-filter evaluator                               |
| Event-based (Internal / Pipedrive / Google Forms / Gmail) | ✅     | Webhook unit at `/hooks/:triggerId` + per-source adapters                                         |
| Condition-based (record meets condition for first time)   | ✅     | Polling unit with `dedupeKey` extractor + "Fire Once Per Record" stored in `trigger_dedupe` table |

### Node 2 — Decision

| PRD                                                   | Status | Built by                                                          |
| ----------------------------------------------------- | ------ | ----------------------------------------------------------------- |
| Multiple named branches per node                      | ✅     | Engine supports N outgoing edges per node                         |
| Operators (equals, contains, gt/lt, empty, one of, …) | ➕     | Operator set lives in the Decision unit (~12 operators × 5 types) |
| Default branch                                        | ✅     | Last-resort edge on the node                                      |
| Multiple Decision nodes per workflow                  | ✅     | Engine is graph-based, not linear                                 |

### Node 3 — API (Pipedrive / Gmail / Google Drive)

| PRD                                             | Status | Built by                                                                                      |
| ----------------------------------------------- | ------ | --------------------------------------------------------------------------------------------- |
| Per-app actions (Get Contact / Get Org / etc.)  | ➕     | One unit pack per integration in `packages/units/`                                            |
| `Lookup By` + `Lookup Value` config             | ✅     | Standard unit config                                                                          |
| `Fields to Fetch` multi-select                  | ➕     | Unit config field + per-app field catalog                                                     |
| **`Store As Prefix`** → `{{prefix_fieldname}}`  | ➕     | Variable registrar: unit declares `outputs.<field>`, prefix is prepended at flow-compile time |
| `If Not Found`: Continue / Stop / Fallback path | ➕     | Engine already supports error edges; add `not_found` named edge variant                       |

### Node 4 — Send Email

| PRD                                       | Status | Built by                                                          |
| ----------------------------------------- | ------ | ----------------------------------------------------------------- |
| Gmail send via connected account          | ➕     | Gmail unit pack + OAuth per-org credentials (Phase 1 connections) |
| Dynamic subject/body with `{{variables}}` | ✅     | JSONata + flat-name compiler                                      |
| Rich-text body editor                     | ➕     | TipTap (or Lexical) in `packages/ui` with variable autocomplete   |
| Attachments from Drive or static upload   | ➕     | Drive unit pack + S3 upload (uploads bucket already in plan)      |
| **Embedded Survey Builder**               | ➕     | See "Survey concept" below — biggest single addition              |

### Survey concept (introduced by §5 Node 4)

| PRD                                                                      | Status | Built by                                                                                                 |
| ------------------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------- |
| Configure survey inline in Send Email node                               | ➕     | Sub-schema on Gmail send unit's `survey` field                                                           |
| Question types: Rating Scale, MCQ, Multi-select, Short/Long Text, Yes/No | ➕     | Question type registry in `packages/ui/survey`                                                           |
| Live preview panel                                                       | ➕     | React preview component reading the same schema                                                          |
| Unique `{{survey_link}}` per run per customer                            | ➕     | New entity `surveys` (id, flow_run_id, schema, expires_at) — link is `https://app.wishup.../surveys/:id` |
| Response submission → webhook                                            | ➕     | `POST /surveys/:id/responses` → emits internal event → triggers Response Capture workflow                |
| Response Destination: Wishup DB / Google Sheet / both                    | ➕     | Survey response handler fans out to N destinations (DB write + Sheets append)                            |
| Thank-you message + customizable submit label                            | ➕     | Stored in survey schema; rendered by the survey page                                                     |

### Node 5 — Add Delay

| PRD                                              | Status | Built by                                                                       |
| ------------------------------------------------ | ------ | ------------------------------------------------------------------------------ |
| Pause for duration (minutes/hours/days)          | ✅     | `ctx.sleep` + `run_waits` table (event-sourced engine)                         |
| "Wait until specific time of day after duration" | ➕     | Additional resolver in Delay unit: `nextOccurrenceOf(duration, timeOfDay, tz)` |
| Timezone-aware                                   | ✅     | `tz` field on every time-bearing unit config                                   |

### Node 6 — AI Call

| PRD                                                                | Status | Built by                                                                                                                                            |
| ------------------------------------------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model selector (Claude Haiku/Sonnet, GPT-4o)                       | ✅     | LLM provider abstraction (Phase 5)                                                                                                                  |
| Token limit + temperature per node                                 | ✅     | Unit config                                                                                                                                         |
| System Instruction + Prompt with `{{variable}}` injection          | ✅     | Resolver runs before provider call                                                                                                                  |
| **Output Variables with format/description/null handling/default** | ➕     | Structured-output extension: builder generates JSON-schema instruction appended to system prompt + parses JSON response back into N named variables |
| Per-output format: Plain Text / Boolean / Number / Date / JSON     | ➕     | Type validators in the AI Call unit                                                                                                                 |

### Node 7 — Get Record (internal Wishup data)

| PRD                                                           | Status | Built by                                                                                            |
| ------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------- |
| Get from Organisation / Subscription / VA / Feedback Response | ➕     | "Wishup Internal" unit pack — same shape as Pipedrive pack, talks to Wishup's existing internal API |
| `Store As Prefix`                                             | ➕     | Same prefix mechanism as Node 3                                                                     |
| `If Not Found` handling                                       | ➕     | Same `not_found` edge as Node 3                                                                     |

⚠️ **Clarify before implementation**: where does Wishup's internal data live? Two options:

1. **Wishup already has an internal API** → we integrate via the unit pack, same as Pipedrive. **Recommended.** Keeps NCB stateless w.r.t. business data.
2. **Wishup wants NCB to host these tables** → we add a `business_records` schema in our Postgres with Organisation/Subscription/VA/Feedback tables. Heavier scope.

Need a one-line decision from the team before scaffolding `packages/units/wishup-internal`.

### Node 8 — Create Record

| PRD                                           | Status | Built by                                                            |
| --------------------------------------------- | ------ | ------------------------------------------------------------------- |
| Create in Wishup Internal                     | ➕     | Wishup Internal unit pack — `create` action                         |
| Field mapping from variables                  | ✅     | Standard unit config + resolver                                     |
| `On Duplicate`: Skip / Update / Create Anyway | ➕     | Unit config field — implementation depends on §Node 7 clarification |

### Node 9 — Update Record

| PRD                                                     | Status | Built by                                    |
| ------------------------------------------------------- | ------ | ------------------------------------------- |
| Find by field + partial update                          | ➕     | Wishup Internal unit pack — `update` action |
| `If Record Not Found`: Stop / Create instead / Continue | ➕     | Named edge + sub-action                     |

## §6 Testing & Preview

| PRD                                      | Status | Built by                                                                                           |
| ---------------------------------------- | ------ | -------------------------------------------------------------------------------------------------- |
| Test Data Panel matching Trigger outputs | ➕     | Builder UI: side panel auto-generated from Trigger's output schema                                 |
| Test Mode runs full workflow in sandbox  | ✅     | Engine `RUN_MODE=test` — Send Email returns preview, Create/Update Record writes to sandbox schema |
| Per-node "eye icon" output preview       | ➕     | Reads from `run_events` for the test run; renders resolved variables, matched branch, status       |
| No real emails / DB writes in Test Mode  | ✅     | Enforced at unit-runtime via `ctx.mode === 'test'` check (covered by contract test)                |

## §7 Workflow examples

Both example workflows (CSAT Survey Outreach + Survey Response Capture) compose entirely from the 9 units. No new primitives required.

## §8 Success metrics

All measurable from event-sourced runs (`run_events`) + structured logs. ✅

## §9 Engineering breakdown (8 epics, ~30 tasks)

All 30 tasks map cleanly to existing phases:

- Epic 1 (Core Runtime) → Phase 2 (engine)
- Epic 2 (Trigger Node) → Phase 2 (triggers)
- Epic 3 (Decision Node) → Phase 2 (engine branches) + a units PR
- Epic 4 (API Node) → Phase 5 (unit packs)
- Epic 5 (Send Email + Survey) → Phase 5 (Gmail pack) + new `surveys` entity (Phase 3 schema PR)
- Epic 6 (AI Call) → Phase 5 (AI pack with structured outputs)
- Epic 7 (Get/Create/Update Record) → Phase 5 (Wishup Internal pack)
- Epic 8 (Testing & Preview) → Phase 2 (test-mode in engine) + Phase 4 (builder UX)

---

## Consolidated list of additions (deltas from current plan)

These are **additions**, not changes to locked decisions:

1. **`flows.status` enum**: add `paused` and `error` values.
2. **`surveys` + `survey_responses` tables**: new entities in `packages/db` schema.
3. **Survey render page**: public route `/surveys/:id` in `apps/web` (the only other external surface besides `/api/auth/*` and `/hooks/:triggerId`).
4. **Survey response endpoint**: `POST /surveys/:id/responses` — internal endpoint that emits a domain event.
5. **Flat-variable compiler**: `{{name}}` → JSONata path at flow-compile time. ~100 LOC + contract test.
6. **`Store As Prefix` mechanism**: prefix prepended to unit's declared output variable names at compile time.
7. **AI Call structured outputs**: extend LLM unit with `outputVariables[]` config + JSON-schema prompt builder + parser.
8. **Rich-text editor in `packages/ui`**: TipTap with `{{variable}}` autocomplete extension.
9. **Unit packs for V1**: Gmail, Pipedrive, Google Drive, Google Sheets, Wishup Internal, AI (Anthropic + OpenAI).
10. **`not_found` named edge** on Get/Update Record units (variant of error edge).
11. **Test Data Panel UI** in builder.
12. **Per-node "eye icon" preview UI** that reads from `run_events`.
13. **Operator catalog** in Decision unit (~12 operators).

## Items to clarify with stakeholder before Phase 5

1. **Wishup internal data location**: external API integration (preferred) or hosted in NCB Postgres?
2. **Gmail "From" account model**: per-user OAuth, or shared ops mailbox(es)?
3. **Survey URL public hostname**: same domain as `apps/web` or separate?
4. **Google Forms event source** (§Node 1 Type B): polling or webhook? (Forms supports both via Apps Script.)

---

## Bottom line

**Architecture is sufficient. No invariants change. Proceed to Phase 0.**
