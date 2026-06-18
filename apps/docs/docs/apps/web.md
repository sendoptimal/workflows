---
sidebar_position: 1
title: apps/web
---

# apps/web — Next.js builder UI

The end-user surface. Sign in, design flows visually, test individual steps, deploy to test/live.

## Stack

- **Next.js 16** (App Router, `typedRoutes: true`, Turbopack)
- **React 19**
- **Tailwind 4** (`@tailwindcss/postcss`)
- **TanStack Query 5** — server cache
- **Better Auth client** via `@ncb/auth/client`
- Hand-rolled Tailwind primitives under `src/components/ui/` (no shadcn dep today)

## Layout

```
apps/web/src/
├── proxy.ts                          BFF proxy to apps/api (cookie passthrough)
├── app/
│   ├── layout.tsx                    root layout
│   ├── providers.tsx                 QueryClient, ToastProvider
│   ├── global-error.tsx              top-level error boundary
│   ├── globals.css                   Tailwind entry
│   ├── page.tsx                      / → redirects by session
│   ├── (auth)/
│   │   ├── layout.tsx
│   │   ├── sign-in/page.tsx
│   │   └── sign-up/page.tsx
│   └── (app)/                        signed-in shell
│       ├── layout.tsx                AppSidebar + tenant guard
│       ├── dashboard/page.tsx        project list + flow list + "New flow" modal
│       ├── flows/[id]/page.tsx       full flow editor
│       ├── connections/page.tsx      connection management (list / create / revoke)
│       └── settings/page.tsx         project settings (members + rename)
├── components/
│   ├── AppHeader.tsx
│   ├── AppSidebar.tsx                 left sidebar: logo, ProjectSwitcher, nav, UserMenu
│   ├── ProjectSwitcher.tsx            project context dropdown
│   ├── UserMenu.tsx                   avatar + sign-out dropdown
│   ├── flow/
│   │   ├── FlowRail.tsx              the linear node rail (Phase 2 graph)
│   │   ├── UnitPickerDialog.tsx      catalog browser from GET /api/units
│   │   ├── StepInspectorDrawer.tsx   tabs: Setup / Test / Raw
│   │   ├── SchemaForm.tsx            zod → form (recursive, expression-aware)
│   │   ├── ExpressionInput.tsx       single-line input with variable picker
│   │   ├── VariablePicker.tsx        autocompletes {{ steps.… }}
│   │   ├── TestStepPanel.tsx         calls POST /flows/:id/nodes/:nodeId/test-run
│   │   ├── BranchConditionEditor.tsx  per-branch condition rows (12 operators)
│   │   ├── ConnectionPicker.tsx      inline connection chooser in Setup tab
│   │   └── RunResultsPanel.tsx       bottom run console (inline test results)
│   └── ui/                           Button, Card, Drawer, Input, Modal, Toast, Badge
└── lib/
    ├── api.ts                        fetch wrapper (credentials: 'include')
    ├── cn.ts                         classnames helper
    ├── expression.ts                 parse {{ steps.x.output.y }} → AST
    ├── flow-types.ts                 wire types matching API responses
    └── session.ts                    server-side session reader
```

## How it talks to the API

`apps/web/src/proxy.ts` is a Next route handler that forwards `/api/*` requests to `apps/api` server-to-server, passing cookies through. The browser only ever talks to `apps/web` — simplifies CORS, keeps the auth cookie first-party.

```mermaid
flowchart LR
  Browser -- /api/flows/abc --> Web[apps/web<br/>route handler]
  Web -- forward + cookies --> API[apps/api]
  API --> DB[(Postgres)]
```

`lib/api.ts` is the thin client used by components and React Query.

## Tour of the flow editor

The most complex page — `app/(app)/flows/[id]/page.tsx` — stitches everything together.

```mermaid
flowchart TB
  subgraph Page[flows/id/page.tsx]
    Rail[FlowRail<br/>node list + insert buttons]
    Picker[UnitPickerDialog]
    Drawer[StepInspectorDrawer]
    Header[Save draft / Publish / Deploy / Run test]
    Results[RunResultsPanel]
  end
  Rail -- insert --> Picker
  Picker -- pick --> Rail
  Rail -- select node --> Drawer
  Drawer --> Setup[Setup tab<br/>SchemaForm + ConnectionPicker]
  Drawer --> Test[Test tab<br/>TestStepPanel]
  Drawer --> Raw[Raw tab<br/>JSON dump]
  Setup -- expression field --> ExprIn[ExpressionInput]
  Setup -- branch node --> BranchEd[BranchConditionEditor]
  ExprIn -- type --> VPick[VariablePicker]
  VPick -- pick var --> ExprIn
  Test -- click Run --> APIcall[POST /api/flows/:id/nodes/:nodeId/test-run]
  Header -- Save --> SaveAPI[POST /api/flows/:id/versions]
  Header -- Deploy --> DeployAPI[POST /api/flows/:id/deploy]
  Header -- Run test --> RunInline[POST /api/flows/:id/test-run-inline]
  RunInline -- result --> Results
```

### `SchemaForm` — zod schemas → forms

The API's `GET /api/units/:packKey/:packVersion/:unitKey` returns the unit's input schema as JSON Schema with `x-ncb-expression: true` annotations on leaf fields that allow `{{ … }}` interpolation. `SchemaForm` walks the schema and renders the right widget per node:

| JSON Schema           | Widget                                                     |
| --------------------- | ---------------------------------------------------------- |
| `string`              | `<Input>` or `<ExpressionInput>` (when `x-ncb-expression`) |
| `string` + `enum`     | `<select>`                                                 |
| `number` / `integer`  | numeric `<Input>`                                          |
| `boolean`             | checkbox                                                   |
| `object`              | nested group; recurses                                     |
| `array` / unsupported | raw-JSON textarea fallback                                 |

Per-path errors are surfaced inline; the form drives local state, parent commits on Save.

### `ExpressionInput` + `VariablePicker`

```tsx
// inside SchemaForm, when annotation says expression-aware
<ExpressionInput
  value={value}
  scope={upstreamScope} // built from previous nodes' outputs
  onChange={onChange}
/>
```

Typing `{{` opens the picker; navigating with arrows + Enter inserts `{{ steps.fetch_user.output.email }}`. Parsing is in `lib/expression.ts` so the same logic that validates also powers autocomplete.

### `TestStepPanel`

Calls the single-step endpoint:

```ts
const res = await api.post(`/api/flows/${flowId}/nodes/${nodeId}/test-run`, {
  triggerSample, // user-supplied or cached
  upstreamOutputs, // last test outputs from previous steps
});
// → { outcome, resolvedInput, output?, error?, events }
```

The result populates the **Raw** tab; the captured sample is `PUT` to `/api/flows/:id/test-samples/:nodeId` so the next session loads with it.

## Auth pages

`(auth)/sign-in/page.tsx` and `sign-up/page.tsx` use Better Auth via `@ncb/auth/client`:

```tsx
'use client';
import { authClient } from '@ncb/auth/client';

const { data } = await authClient.signIn.email({ email, password });
if (data?.twoFactorRequired) router.push('/2fa');
else router.push('/dashboard');
```

After sign-in, `app/(app)/layout.tsx` calls `POST /api/bootstrap` to ensure an org + default project exist (idempotent), then renders the app shell.

## Dashboard

```mermaid
sequenceDiagram
  participant User
  participant Web
  participant API
  User->>Web: visit /dashboard
  Web->>API: GET /api/projects
  Web->>API: GET /api/projects/:projectId/flows
  Web-->>User: render project switcher + flow list
  User->>Web: click "New flow"
  Web->>API: POST /api/projects/:projectId/flows { name }
  Web->>Web: router.push(`/flows/${id}`)
```

## What is NOT here yet

- `@xyflow/react` canvas — today the editor uses a linear `FlowRail`; the canvas lands when loops do.
- TipTap rich-text editor for email bodies.
- Public `/surveys/:id` route.
- Run history page / SSE event stream.
