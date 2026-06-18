---
sidebar_position: 7
title: '@ncb/auth'
---

# @ncb/auth

The shared Better Auth instance. Server and client exports live here so the API, web, and any background tasks always reach the same configuration.

## Stack

- **Better Auth 1.6.13** with the Organization, Passkeys, 2FA, and OAuth plugins.
- Sessions stored in Postgres (cookie-based).
- Email verification + 2FA required for org owners.

## Exports

| Path               | Purpose                                                                    |
| ------------------ | -------------------------------------------------------------------------- |
| `@ncb/auth`        | `AUTH_PACKAGE_VERSION`, `Auth`, `AuthClient` types (intentionally minimal) |
| `@ncb/auth/server` | `getAuth()` — server-side Better Auth instance (singleton)                 |
| `@ncb/auth/client` | `authClient` — Better Auth React hooks (used by `apps/web`)                |

Internals:

```
packages/auth/src/
├── server.ts             getAuth() with organization + passkey + twoFactor plugins
├── client.ts             authClient (React hooks)
├── mailer.ts             nodemailer transport — Mailhog locally, SES in prod
└── templates/            EJS
    ├── layout.ejs
    ├── verify-email.ejs
    ├── reset-password.ejs
    └── org-invite.ejs
```

The Better Auth schema is declared in [`packages/db/prisma/models/auth.prisma`](./db#auth-tables) so it migrates alongside the rest of the app.

## Server-side use (`apps/api`)

```ts
// apps/api/src/plugins/auth.ts
const auth = getAuth();
app.all('/api/auth/*', toNodeHandler(auth.handler));

app.addHook('preHandler', async (req) => {
  const session = await auth.api.getSession({ headers: req.headers });
  if (session?.activeOrganizationId) enterTenant(session.activeOrganizationId);
});
```

## Tables

Better Auth's tables (`User`, `Session`, `Account`, `Verification`, plus plugin tables for `Organization`/`Member`/`Invitation`, `Passkey`, `TwoFactor`) are declared in our Prisma schema at [`packages/db/prisma/models/auth.prisma`](./db#auth-tables) and migrated by Prisma. Better Auth reads/writes them through its Prisma adapter at runtime.

## Mailer

`mailer.ts` is a small nodemailer wrapper used by Better Auth hooks. EJS templates under `src/templates/` render verification, password reset, and org invite emails. Local dev sends to **Mailhog** (`localhost:8025`); production env wires SMTP from AWS Secrets Manager.

## Peer deps

Better Auth pulls in optional peers for several adapters (Vue, Svelte, Solid, Mongo, etc.). The root `package.json`'s `pnpm.peerDependencyRules.ignoreMissing` silences these for adapters we don't use.

## OAuth

Each provider is configured via env (`GOOGLE_CLIENT_ID`, `GITHUB_CLIENT_ID`, etc.). Local dev uses Mailhog for email verification, so no real SMTP needed.

## 2FA requirement for owners

Enforced at the application layer: when an org owner signs in without 2FA enrolled, the API returns a `setup_2fa_required` step and the web app gates all org actions until 2FA is complete. See the `auth-hardening` contract spec for the full list of invariants.

## Worked example — sign-in with 2FA + tenant binding

```mermaid
sequenceDiagram
  participant Browser
  participant Web as apps/web
  participant API as apps/api
  participant BA as Better Auth
  participant DB as Postgres
  Browser->>Web: submit email + password
  Web->>API: POST /api/auth/sign-in/email
  API->>BA: auth.api.signInEmail({ email, password })
  BA->>DB: SELECT user, account
  DB-->>BA: hashed password matches
  BA-->>API: { sessionToken, twoFactorRequired: true }
  API-->>Web: 200 { twoFactorRequired }
  Browser->>Web: enter TOTP
  Web->>API: POST /api/auth/two-factor/verify-totp
  API->>BA: verify
  BA-->>API: session cookie set, session.activeOrganizationId = orgX
  API-->>Browser: Set-Cookie: better-auth.session_token=...

  Note over Browser,API: subsequent request
  Browser->>API: GET /api/me  (cookie)
  API->>BA: getSession({ headers })
  BA-->>API: { user, activeOrganizationId: orgX }
  API->>API: enterTenant(orgX)   ← sets app.org_id GUC
  API->>DB: tenant-scoped queries (RLS active)
  API-->>Browser: 200 { user, currentOrg }
```

## Worked example — client-side hook

```tsx
// apps/web/src/components/sign-in-form.tsx
'use client';
import { authClient } from '@ncb/auth/client';

export function SignInForm() {
  const signIn = async (email: string, password: string) => {
    const { data, error } = await authClient.signIn.email({ email, password });
    if (error) return alert(error.message);
    if (data.twoFactorRequired) router.push('/2fa');
    else router.push('/');
  };
  // ... form jsx
}
```

The `authClient` is the same Better Auth React hooks shipped by the upstream library — we just hand you a pre-configured singleton so URL/baseURL is consistent across the app.
