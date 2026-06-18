---
sidebar_position: 4
title: '@ncb/units-cli'
---

# @ncb/units-cli

A small Node binary, **`ncb-units`**, that scaffolds new unit packs and units.

## Status

:::warning Stub
The CLI is a Phase 0 placeholder. Today it prints an error and exits non-zero. The full implementation lands in Phase 2.

```ts
// src/cli.ts
console.error('ncb-units: CLI not implemented yet (Phase 2).');
process.exit(1);
```

:::

## Planned commands

| Command                 | Effect                                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ncb-units init <pack>` | Create `packages/unit-<pack>/` with `package.json` (incl. `ncb-unit-pack` keyword), `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `src/index.ts` (empty pack), `src/units/`. |
| `ncb-units add <unit>`  | Add `src/units/<unit>.ts` with `defineUnit` skeleton + Zod schemas + a Vitest file under `src/units/__tests__/`.                                                                         |

## Until it ships

Copy [`packages/units-utils`](./units-utils), rename, strip the example units, add your own. The two files that drive discovery are:

1. `package.json` `keywords: ["ncb-unit-pack"]`
2. `src/index.ts` default-exports `defineUnitPack(...)`

## Worked example — manual scaffold today

```bash
# from repo root
cp -r packages/units-utils packages/unit-slack
cd packages/unit-slack

# 1. rename in package.json
sed -i '' 's/@ncb\/unit-utils/@ncb\/unit-slack/' package.json

# 2. clear example units
rm -rf src/units && mkdir src/units
cat > src/index.ts <<'TS'
import { defineUnitPack } from '@ncb/sdk';
export default defineUnitPack({
  key: 'slack',
  displayName: 'Slack',
  version: '0.1.0',
  units: [],
});
TS

# 3. write your first unit (see SDK → Slack-poster walkthrough)
code src/units/slack-post.ts

# 4. wire + build + verify discovery
pnpm install                          # workspace already globs packages/*
pnpm --filter @ncb/unit-slack build
pnpm --filter @ncb/worker dev         # should log "N pack(s)" including 'slack'
```

## When the CLI lands (Phase 2)

```bash
npx ncb-units init slack              # equivalent to steps 1-2 above
npx ncb-units add slack_post --pack slack
# → src/units/slack-post.ts with defineUnit skeleton
# → src/units/__tests__/slack-post.spec.ts with a stub Vitest case
```
