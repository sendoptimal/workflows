---
sidebar_position: 1
title: Setup
---

# Local development setup

## Prerequisites

- **Node ≥ 22.13** (LTS). Check with `node -v`.
- **pnpm 10.18+**. `npm i -g pnpm` or `corepack enable`.
- **Docker** with Compose v2 (for Postgres / Valkey / MinIO / Mailhog).

## First run

```bash
git clone <repo> && cd ncb-w
pnpm install
docker compose up -d         # Postgres 17, Valkey 8, MinIO, Mailhog
pnpm db:migrate              # apply Prisma migrations
pnpm db:seed                 # one org + one owner user
pnpm dev                     # turbo runs web + api + worker in parallel
```

Open `http://localhost:3000`.

## Services

| Service     | Port                  | Purpose                      |
| ----------- | --------------------- | ---------------------------- |
| `apps/web`  | 3000                  | Next.js                      |
| `apps/api`  | 3001                  | Fastify                      |
| `apps/docs` | 3100                  | Docusaurus (this site)       |
| Postgres    | 5432                  | DB                           |
| Valkey      | 6379                  | Queue + cache                |
| MinIO       | 9000 / 9001 (console) | S3-compatible object storage |
| Mailhog     | 8025 (web UI)         | SMTP catcher                 |

## Environment

Copy `.env.example` to `.env` at the repo root. Real environments pull secrets from AWS Secrets Manager via the ECS task role — never check secrets in.

## Docs site

```bash
pnpm --filter @ncb/docs dev      # http://localhost:3100
pnpm --filter @ncb/docs build    # static output → apps/docs/build/
```

## Worked example — a fresh-clone smoke check

After `pnpm install && docker compose up -d`, run this to confirm everything is healthy:

```bash
# 1. DB reachable + migrations applied
pnpm db:migrate
# expected: "All migrations have been successfully applied"

# 2. API boots
curl -s http://localhost:3001/healthz
# expected: {"status":"ok"}

# 3. Swagger UI rendered
open http://localhost:3001/docs

# 4. Worker discovers packs
pnpm --filter @ncb/worker build && node apps/worker/dist/main.js
# expected: [worker] 1 pack(s), 4 unit(s)   (just unit-utils for now)
# without REDIS_URL set, it exits cleanly after the registry boot log.

# 5. End-to-end — fire a webhook trigger via curl
export HOOK_ID=...               # publicId from `pnpm db:seed` output
export SECRET=...                # hmacSecret printed by the seed
BODY='{"hello":"world"}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $2}')
curl -s -X POST http://localhost:3001/hooks/$HOOK_ID \
  -H "content-type: application/json" \
  -H "x-ncb-signature: $SIG" \
  -H "idempotency-key: $(uuidgen)" \
  -d "$BODY"
# expected: {"runId":"...","enqueued":true}
```

## Troubleshooting

| Symptom                            | Likely cause                                                | Fix                                         |
| ---------------------------------- | ----------------------------------------------------------- | ------------------------------------------- |
| `pnpm install` fails on Node 22.12 | engines requires ≥22.13                                     | `nvm install 22.13 && nvm use 22.13`        |
| API boots but webhook returns 500  | `REDIS_URL` unset and engine plugin couldn't enqueue        | `export REDIS_URL=redis://localhost:6379`   |
| Webhook returns 401                | HMAC mismatch (raw body vs JSON re-stringified)             | sign over the EXACT bytes you POST          |
| Worker logs `0 pack(s)`            | the pack you copied is missing `keywords:["ncb-unit-pack"]` | add it to `package.json`, `pnpm i`, rebuild |
| Prisma can't connect               | docker compose not started                                  | `docker compose ps`, then `up -d` if needed |
