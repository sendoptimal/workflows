# syntax=docker/dockerfile:1.7
#
# Single multi-stage build for the API and the worker. Both run the same
# monorepo, so we install + build once in `build`, then split into two thin
# runtime targets that differ only in their entrypoint.
#
#   docker build --target api    -t workflows-api    .
#   docker build --target worker -t workflows-worker .
#
# Env (REDIS_URL, DATABASE_URL, NCB_KEK, …) is injected at runtime by ECS task
# definitions / the dev instance — never baked into the image.

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Non-interactive pnpm (allows the --prod reinstall in the prune stage to remove
# the existing modules dir without a TTY).
ENV CI=true
# openssl + ca-certificates: required by Prisma's query engine and for TLS to
# Upstash (rediss://) and Neon (sslmode=require).
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.18.2 --activate
WORKDIR /app

# ---------- build: install all deps, generate Prisma client, compile ----------
FROM base AS build
# Copy the whole workspace. We deliberately do a full copy (rather than a
# manifest-only pre-install) because Prisma's generate + turbo's build need the
# real source; layer caching is handled by the CI builder cache.
COPY . .
# Install only the api+worker dependency graph (the `...` suffix pulls in their
# workspace deps). This skips Next.js/docs deps without dropping those packages
# from the workspace, which the lockfile still references.
RUN pnpm install --frozen-lockfile --filter "@ncb/api..." --filter "@ncb/worker..."
# Prisma client is generated into packages/db/src/generated (custom output) and
# is gitignored, so it MUST be generated inside the image before tsc runs.
RUN pnpm --filter @ncb/db db:generate
RUN pnpm --filter "@ncb/api..." --filter "@ncb/worker..." build

# ---------- prune: drop dev dependencies for a smaller runtime ----------
FROM build AS prune
RUN pnpm install --frozen-lockfile --prod --ignore-scripts \
  --filter "@ncb/api..." --filter "@ncb/worker..."

# ---------- api runtime (generic / container) ----------
FROM base AS api
ENV NODE_ENV=production
WORKDIR /app
# Bring built dist + pruned prod node_modules (pnpm symlink layout preserved).
COPY --from=prune /app ./
EXPOSE 4000
# Direct node entry — NOT the package.json "start" (which wraps dotenv for local dev).
CMD ["node", "apps/api/dist/main.js"]

# ---------- api on Lambda (API Gateway + AWS Lambda Web Adapter) ----------
# The adapter is a Lambda extension that proxies API Gateway HTTP API (v2)
# events to the Fastify server over localhost — the app runs unchanged. Built
# as its own target so the ECS worker image is unaffected.
FROM api AS api-lambda
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.8.4 /lambda-adapter /opt/extensions/lambda-adapter
# Fastify must listen where the adapter probes. /healthz gates readiness.
ENV API_PORT=8080
ENV API_HOST=0.0.0.0
ENV AWS_LWA_PORT=8080
ENV AWS_LWA_READINESS_CHECK_PATH=/healthz
CMD ["node", "apps/api/dist/main.js"]

# ---------- worker runtime ----------
FROM base AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prune /app ./
# Role is selected at runtime via NCB_WORKER_ROLE (runs|triggers|poller|refresher|all).
CMD ["node", "apps/worker/dist/main.js"]
