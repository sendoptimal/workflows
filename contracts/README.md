# Contract tests

The **non-negotiable test layer**. Each `*.spec.ts` file in this directory pins a load-bearing invariant of the system. They live forever; cases get added, never removed.

Spec files match the list in [`/memories/repo/knowledge/13-testing.md`](../docs/13-testing.md).

## Run

```
pnpm test:contracts        # from repo root
```

CI blocks merge on a single failure here.

## Adding a feature

1. Open (or create) the relevant spec file.
2. Write the failing case(s) first.
3. Implement.
4. `pnpm test:contracts` green.
5. Open PR.

Every Phase 0 spec is currently `describe.skip(...)` so CI stays green during scaffolding. Each gets unskipped + filled in when its owning feature lands.
