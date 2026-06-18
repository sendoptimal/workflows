---
sidebar_position: 6
title: Security
---

# Security non-negotiables

These are part of "definition of done" for every feature, not a hardening pass.

## Authentication & sessions

- Email verification, **passkeys**, and **2FA** in MVP. 2FA is **required** for org owners.
- Sessions in Postgres, cookie-based (Better Auth defaults).
- OAuth (Google, GitHub, etc.) via Better Auth plugins.

## Network & request safety

- **SSRF guard** on every outbound HTTP from a unit. `ctx.fetch` blocks AWS metadata IPs (169.254.169.254), link-local, RFC1918, loopback, and IPv6 equivalents. Throws `SsrfBlockedError`.
- **AWS WAF** in front of the ALB. ECS / RDS / Valkey live in private subnets.
- **Strict CSP** on web. **CSRF tokens** on state-changing forms.
- **Rate limiting** via `@fastify/rate-limit` on auth and webhook endpoints.

## Step isolation

- Every unit runs in an **`isolated-vm`** sandbox per step. No access to the host filesystem, env, or network — only what `ctx` exposes (`fetch`, `kv`, `logger`, `recordUsage`, suspenders).

## Secrets

- **KMS envelope encryption** for all stored secrets, with `kek_version` rotation.
- Local dev secrets in `.env` files (gitignored). Real environments pull from AWS Secrets Manager via the ECS task role.
- IAM is least-privilege **per ECS task role**.
- GitHub Actions deploys via **OIDC**, no long-lived AWS keys.

## Data protection

- **RLS** on every tenant-scoped table (see [Multi-tenancy](./multi-tenancy)).
- **PII tagging.** The SDK exports `pii(...)` / `parsePii(...)` so unit outputs can mark fields as PII. The engine redacts marked fields from logs.
- Contract test [`no-secret-leak.spec.ts`](../contracts/overview) fails CI on any API response containing a secret-named field.

## Signature verification

For webhooks, units use helpers from `@ncb/sdk/signatures`:

- `verifyHmac(opts)` — generic constant-time HMAC.
- `verifyHmacSha256(opts)` — common case.
- `verifyStripeSignature(...)` — Stripe `t=...,v1=...` header with timestamp tolerance.
- `verifyGithubSignature(...)` — `sha256=...` header.

All throw `SignatureMismatchError` or `SignatureFormatError` on failure.

## Worked example — SSRF guard catches an attack

A user creates a Decision unit whose URL field contains `{{ steps.trigger.output.callback_url }}`. An attacker fires the webhook with `callback_url: "http://169.254.169.254/latest/meta-data/iam/security-credentials/"`.

```ts
// inside the unit
const res = await ctx.fetch(ctx.inputs.url);
// ↳ throws SsrfBlockedError({ host: '169.254.169.254', reason: 'aws-metadata' })
```

The engine catches the thrown error, appends `step.failed { code: 'sdk.ssrf_blocked', retryable: false }`, and the run fails with a clear reason. AWS credentials never leave the worker.

Block list inside `ctx.fetch`:

| Range                                         | Reason                       |
| --------------------------------------------- | ---------------------------- |
| `169.254.169.254`, `fd00:ec2::254`            | AWS / IPv6 instance metadata |
| `169.254.0.0/16`, `fe80::/10`                 | Link-local                   |
| `127.0.0.0/8`, `::1/128`                      | Loopback                     |
| `10/8`, `172.16/12`, `192.168/16`, `fc00::/7` | RFC1918 / ULA                |

DNS resolution happens once, then both the hostname and resolved IPs are checked.

## Worked example — HMAC verification on `POST /hooks/:publicId`

Stripe sends:

```
Stripe-Signature: t=1717000000,v1=4f6c...
body: {"id":"evt_123",...}
```

Inside `apps/api/src/routes/hooks.ts` we already verify the raw bytes:

```ts
verifyWebhookSignature({
  raw: req.raw.body, // captured by the content-type parser
  header: req.headers['stripe-signature'],
  secret: trigger.hmacSecret,
});
```

`verifyStripeSignature` then:

1. Parses `t=` and `v1=` from the header. Missing/malformed → `SignatureFormatError`.
2. Recomputes `HMAC_SHA256(secret, "${t}.${rawBody}")` and compares to `v1` using `crypto.timingSafeEqual`. Mismatch → `SignatureMismatchError`.
3. Rejects if `|now - t| > 300s`. Stops replay of an old captured request.

API responds 401 on either error. The contract test [`auth-hardening.spec.ts`](../contracts/overview) holds these invariants.

## Worked example — PII redaction

```ts
import { pii } from '@ncb/sdk/pii';

run: async (ctx) => {
  const user = await ctx.fetch('https://crm/users/123').then((r) => r.json());
  return {
    id: user.id,
    email: pii('email')(user.email), // tagged
    name: user.name, // not tagged
  };
};
```

When the engine appends `step.succeeded`, the `output.email` field is stored as `'[redacted:email]'` in `run_events` and `run_logs`. The next unit downstream still receives the plaintext via in-memory `steps.<id>.output.email` — the redaction only happens at the persistence boundary. The [`pii.spec.ts`](../contracts/overview) contract holds this.
