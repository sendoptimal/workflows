---
sidebar_position: 8
title: "@ncb/shared"
---

# @ncb/shared

Cross-cutting types, errors, and Zod schemas used by more than one package but too small to deserve their own home.

## Typical contents

- **`NcbError`** — base error class. Uses `public override readonly cause` (TS 6 requires the explicit `override`).
- **Constants** — `FLOW_STATUSES`, `ENVIRONMENTS`, `ORG_ROLES`, `PROJECT_ROLES`.
- **Types** — `FlowStatus`, `Environment`, `OrgRole`, `ProjectRole`.
- **Helpers** — `hasProjectRole(actual, min): boolean` — checks if a role meets a minimum threshold.
- **Common Zod schemas** — e.g. `orgIdSchema`, `runIdSchema`, ISO timestamps.
- **DTO types** that cross the API ↔ web boundary independent of route schemas.

```ts
import { hasProjectRole, NcbError, FLOW_STATUSES, PROJECT_ROLES } from '@ncb/shared';

// Role check: is the user at least an editor?
if (!hasProjectRole(member.role, 'editor')) throw new ForbiddenError();
```

## Rule

If something is needed in **exactly one** package, leave it there. Promote to `@ncb/shared` only when the second consumer appears, to avoid `@ncb/shared` turning into a junk drawer.

## What does NOT belong here

- Anything Fastify-specific (lives in `apps/api`)
- Anything Prisma-specific (lives in `@ncb/db`)
- Anything that would create a cycle (e.g. `@ncb/sdk` must not depend on `@ncb/shared` for unit-author-facing types; the SDK exports its own)

## Worked example — extending `NcbError`

```ts
// packages/shared/src/errors/base.ts
export class NcbError extends Error {
  public override readonly cause?: unknown;     // TS 6 needs override
  public readonly code: string;
  public readonly retryable: boolean;
  constructor(opts: { code: string; message: string; cause?: unknown; retryable?: boolean }) {
    super(opts.message);
    this.name = 'NcbError';
    this.code = opts.code;
    this.retryable = opts.retryable ?? false;
    this.cause = opts.cause;
  }
}

// downstream package
export class ConnectionExpiredError extends NcbError {
  constructor(connectionId: string, cause?: unknown) {
    super({
      code: 'auth.connection_expired',
      message: `Connection ${connectionId} expired`,
      retryable: false,
      cause,
    });
    this.name = 'ConnectionExpiredError';
  }
}
```

## Worked example — promoting a type

`RunStatus` was first declared in `@ncb/engine`. Once both `apps/api` (for `/api/runs/:id` responses) and `apps/web` (for the run-list UI types) needed it without depending on the engine, it moved to `@ncb/shared`:

```ts
// packages/shared/src/enums.ts
export const RunStatus = {
  Pending:   'pending',
  Running:   'running',
  Suspended: 'suspended',
  Completed: 'completed',
  Failed:    'failed',
  Cancelled: 'cancelled',
} as const;
export type RunStatus = (typeof RunStatus)[keyof typeof RunStatus];
```

Rule of thumb — promote on the **second** consumer, not the first.
