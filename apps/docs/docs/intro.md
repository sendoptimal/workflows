---
slug: /
sidebar_position: 1
title: Introduction
---

# NCB — Workflow Builder

**NCB** is a self-hosted, multi-tenant no-code workflow builder. Every customer is an organisation in the same system; no tenant is special-cased anywhere in code.

A **workflow** is a directed graph of **units** (the PRD calls them "nodes"). When a **trigger** fires, the **engine** walks the graph, runs each unit with inputs resolved from upstream outputs, and persists every state transition to an event log.

## V1 unit types (9)

| Unit              | Purpose                                                         |
| ----------------- | --------------------------------------------------------------- |
| **Trigger**       | Time / event / condition entry point                            |
| **Decision**      | Branch on conditions over variables                             |
| **API**           | Fetch from connected external systems (Pipedrive, Gmail, Drive) |
| **Send Email**    | Send Gmail with optional embedded survey                        |
| **Add Delay**     | Pause minutes / hours / days                                    |
| **AI Call**       | Prompt an LLM and extract typed named outputs                   |
| **Get Record**    | Read a record from the tenant's internal data system            |
| **Create Record** | Create a record in the tenant's internal data system            |
| **Update Record** | Update a record in the tenant's internal data system            |

## A worked example — "new GitHub issue → email me"

Imagine a flow with three nodes:

```mermaid
flowchart LR
  T[Trigger: github.issue_opened<br/>type=webhook] --> D{Decision:<br/>label == 'urgent'?}
  D -- yes --> E[Send Email<br/>to: me@example.com]
  D -- no --> X([end])
```

What happens when GitHub fires the webhook:

1. **Ingress.** GitHub POSTs to `https://app/hooks/<publicId>`. The API verifies the HMAC, claims an idempotency key, captures a sample for the builder UI, and enqueues `run.execute` on `ncb.runs` with `{ runId, orgId, graph, triggerInput }`.
2. **Worker picks it up.** `mountRunWorker` pulls the job, looks up units in the `UnitRegistry`, calls `runFlow(...)`.
3. **Step 1 — Trigger.** Outputs the GitHub payload as `steps.trigger.output`. Engine appends `run.started` + `step.succeeded` to `run_events`.
4. **Step 2 — Decision.** Reads `{{ steps.trigger.output.issue.labels }}`, evaluates `'urgent' in labels`. Routes to next node.
5. **Step 3 — Send Email.** Resolves the connected Gmail account, calls `gmail.users.messages.send`. Idempotency-keyed so a worker retry does not double-send.
6. **Done.** Engine appends `run.completed`. The UI's run list refreshes from `run_steps`.

## Where to read next

- New here? Start with [Architecture overview](./architecture/overview).
- Want to see how a run executes end-to-end? [Architecture › Event sourcing](./architecture/event-sourcing).
- Adding a unit? Read [Packages › SDK](./packages/sdk), then [Packages › unit-utils](./packages/units-utils) for the template, then [Development › Workflows](./development/workflows#adding-a-new-unit-pack).
- Setting up locally? Jump to [Development › Setup](./development/setup).
- Looking for a term? See the [Glossary](./reference/glossary).
