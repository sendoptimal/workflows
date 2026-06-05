# Changesets

Each PR with a user-facing change must include a changeset:

```
pnpm changeset
```

Pick the changed packages, the bump type (patch/minor/major), and write a short summary.

Apps (`@ncb/web`, `@ncb/api`, `@ncb/worker`, `@ncb/contracts`) are private and version-ignored. Public packages (SDK, unit packs, UI, shared, db, auth, config) follow semver.
