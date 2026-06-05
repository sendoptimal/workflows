---
sidebar_position: 9
title: "@ncb/ui"
---

# @ncb/ui

Reusable React components consumed by `apps/web` and by the public `/surveys/:id` page bundle.

## What lives here

- **shadcn/ui primitives** (button, dialog, form, etc.) wired to the project's Tailwind 4 theme tokens.
- **Survey builder** — drag-and-drop survey composer used in the Send Email unit's optional embedded survey.
- **Variable-aware editors** — TipTap-based rich-text editor with autocomplete for flow variables (`{{ steps.x.output.y }}`), and Monaco-based expression editor.

## Why a separate package

- Reused in two places: the builder UI (`apps/web`) and the public survey page (which may be its own deployed route).
- Lets `apps/web` stay focused on routing, data fetching, and app-shell concerns.

## Status

Phase 0 scaffold. The components themselves land alongside the Phase 4 builder UI.

## Worked example — variable-aware editor (Phase 4 sketch)

The template editor used inside the Send Email unit autocompletes variables from upstream steps:

```mermaid
flowchart LR
  Up1[Step: fetch_user<br/>output: { id, email, name }] -. provides .-> Scope
  Up2[Step: trigger<br/>output: { issue: { title, url } }] -. provides .-> Scope
  Scope[(VariableScope)]
  Editor[<TemplateEditor scope={...} />] -- typeahead on '{{' --> Scope
  Editor -- emits --> Out["Hi {{ steps.fetch_user.output.name }},<br/>see {{ steps.trigger.output.issue.url }}"]
```

### Component signature

```tsx
// packages/ui/src/template-editor.tsx
export interface TemplateEditorProps {
  value: string;
  onChange: (next: string) => void;
  scope: VariableScope;          // built from the flow's upstream nodes
  placeholder?: string;
}
export function TemplateEditor(props: TemplateEditorProps): JSX.Element;
```

### Resolution at runtime

The string the user authored is shipped as-is into the `inputs` of the downstream node. The engine's resolver (see [`@ncb/engine`](./engine#interpolation)) does the substitution at execution time, not at save time — because the upstream output values only exist per-run.

## Survey builder — data shape

The Send Email unit can attach a survey; the builder produces this JSON shape:

```ts
export interface SurveyDefinition {
  id: string;
  questions: Array<
    | { id: string; type: 'short_text';  label: string; required?: boolean }
    | { id: string; type: 'long_text';   label: string; required?: boolean }
    | { id: string; type: 'single_choice'; label: string; options: string[] }
    | { id: string; type: 'rating';      label: string; max: 5 | 10 }
  >;
}
```

When the recipient submits at `/surveys/:id`, the response payload becomes a `survey.submitted` event that can resume a waiting flow via `ctx.waitFor`.
