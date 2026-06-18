# Wishflow infrastructure (Terraform)

AWS hosts the **API + workers** on ECS Fargate (Spot). The frontend is on
Vercel; Redis is **Upstash**; Postgres is **Neon** — both are referenced (you
create them in their consoles and paste connection strings into
`terraform.tfvars`). Every container is the same image built from the repo's
root `Dockerfile` (`api` + `worker` targets).

## Layout

```
modules/
  ecs-service/    Reusable Fargate service: task def + Spot service + logs + autoscaling
  queue-metrics/  Lambda that publishes BullMQ queue depth → CloudWatch (drives worker scaling)
environments/
  shared/   VPC, the ONE shared ALB, security groups, ECR repos, GitHub OIDC deploy role   ← apply first
  prod/     ECS cluster: api + 4 dedicated worker-role services, autoscaled
  dev/      ECS cluster: api + worker(all), small
```

`prod` and `dev` both read `shared` via `terraform_remote_state` (local backend
by default). **Apply order: `shared` → then `prod` and/or `dev`.**

## Architecture

- **API and workers are separate services everywhere.** They never share a task.
- **Each environment is its own ECS cluster** on **Fargate Spot** (cost). They
  share **one ALB** (in `shared`); with no custom domain yet, environments are
  separated by listener port: **prod → `:80`**, **dev → `:8080`**.

### prod — every worker role is a dedicated, independently-scaling service

| service              | role                        | replicas       | scaling signal                      |
| -------------------- | --------------------------- | -------------- | ----------------------------------- |
| `api`                | HTTP API (ALB)              | 2→10           | ALB requests/target + CPU           |
| `worker-runs`        | `runs` (flow execution)     | 1→20           | **ncb.runs backlog per task** + CPU |
| `worker-triggers`    | `triggers` (scheduler)      | 1→2            | CPU                                 |
| `worker-poller`      | `poller` (polling triggers) | 1→4            | **ncb.polls backlog per task**      |
| `worker-maintenance` | `refresher` + `reaper`      | **1 (pinned)** | none — see below                    |

`worker-maintenance` is **deliberately not autoscaled**: the token refresher and
the orphaned-run reaper are singletons and must not run as parallel copies. It
keeps a small on-demand base so it survives Spot reclamation.

### dev — same shape, minimal

| service  | role                              | replicas       |
| -------- | --------------------------------- | -------------- |
| `api`    | HTTP API (ALB `:8080`)            | 1→3 (CPU)      |
| `worker` | `all` (every role in one process) | **1 (pinned)** |

The dev worker runs `NCB_WORKER_ROLE=all`, so it's a singleton for the same
reason maintenance is in prod. Need to load-test worker scaling? That's what
prod's per-role split is for.

### How scaling answers "1 workflow vs 500 workflows"

Worker scaling keys off **queue backlog per task**, not per-user or per-flow. A
1-minute Lambda (`modules/queue-metrics`) reads `LLEN`/`ZCARD` of the BullMQ
queues from Upstash's REST API and publishes `QueueDepth` to CloudWatch. The
`worker-runs` / `worker-poller` services target-track `QueueDepth / RunningTaskCount`:
backlog rises → tasks scale out → backlog drains → scale back in. So whether one
tenant fires 500 flows or 500 tenants fire one, capacity tracks total load. The
`api` scales independently on request rate.

## Prerequisites

1. **Upstash Redis** → copy the `rediss://` URL and the REST URL + token.
2. **Neon Postgres** → copy the `postgres://...?sslmode=require` URL.
3. `NCB_KEK` — base64 of 32 random bytes (`openssl rand -base64 32`). Must match
   the key that encrypted existing connections.
4. (Optional) S3 backend bucket + DynamoDB lock table; then uncomment the
   `backend "s3"` blocks in each `versions.tf` and `terraform init -migrate-state`.

## First deploy

```bash
# 0. Shared platform (VPC, ALB, ECR, OIDC deploy role) — once.
cd environments/shared && terraform init && terraform apply
#    Note the github_deploy_role_arn output.

# 1. Configure CI (one-time, in the GitHub repo):
#    Create Environments "prod" and "dev", each with secrets:
#      AWS_DEPLOY_ROLE_ARN = <github_deploy_role_arn>
#      DATABASE_URL        = <that env's Neon URL>

# 2. First image push + apply. CI does this on every push to main, but for the
#    very first apply the services need an image to pull:
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REGION=us-east-1; REG=$ACCOUNT.dkr.ecr.$REGION.amazonaws.com
aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin $REG
docker build --target api    -t $REG/wishflow-api:prod    .
docker build --target worker -t $REG/wishflow-worker:prod .
docker push $REG/wishflow-api:prod && docker push $REG/wishflow-worker:prod

# 3. Apply the environment.
cd ../prod && cp terraform.tfvars.example terraform.tfvars   # fill in
terraform init && terraform apply
#    outputs.api_url is the ALB URL → point Vercel at it.
```

`dev` is the same, against its own `terraform.tfvars` and the `:dev` image tag.

## CI/CD (`.github/workflows/deploy.yml`)

Keyless via GitHub OIDC (no static AWS keys). On every push to `main`:

1. **`checks`** — `format:check`, `lint`, `typecheck`, `test`, `test:contracts`,
   `build`. The deploy job does not start unless these pass.
2. **`deploy`** — build/push `api` + `worker` images (`<env>` channel tag +
   `<env>-<sha>`), `prisma migrate deploy` against Neon, then
   `aws ecs update-service --force-new-deployment` on every service. Fargate
   pulls the new image; no Terraform run is needed for app deploys.

prod deploys automatically on push to `main`; dev is `workflow_dispatch`
(pick the `dev` environment). Roll back by re-running with a pinned
`image_tag=<env>-<sha>` (`terraform apply`) or re-pushing a known-good image.

## Adding HTTPS / a domain later

Today the ALB is HTTP-only (no domain → no trusted ACM cert). With a domain in
Route53, switch to a single `:443` listener with an ACM cert and **host-based**
routing (`api.<domain>` → prod TG, `dev-api.<domain>` → dev TG), then close
`:80`/`:8080` on the ALB security group in `shared`. The clusters, services, and
target groups don't change.

## Cost notes (Spot + credits)

- All tasks run on **Fargate Spot**. Workers drain gracefully on the 2-min
  interruption signal, and BullMQ retries + the reaper recover any interrupted
  run, so reclamation is safe.
- **No NAT gateway** — tasks run in public subnets with locked-down security
  groups (only the ALB can reach the API; workers have no inbound).
- One **shared ALB** across both environments.
- The prod `worker-maintenance` singleton keeps a small on-demand base so it
  survives Spot reclamation.
