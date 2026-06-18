# Wishflow infrastructure (Terraform)

AWS hosts the **API + worker**. The frontend is on Vercel; Redis is **Upstash**;
Postgres is **Neon** — both are referenced (you create them in their consoles
and paste connection strings into `terraform.tfvars`).

## Layout

```
modules/
  ecs-service/    Reusable Fargate service: task def + Spot service + logs + autoscaling
  queue-metrics/  Lambda that publishes BullMQ queue depth → CloudWatch (drives worker scaling)
environments/
  shared/   VPC, the ONE shared ALB, security groups, ECR repos   ← apply first
  prod/     ECS Fargate Spot: api + 4 worker roles, autoscaled
  dev/      Single EC2 Spot instance (ASG, default 1) running api + worker(all)
```

Both `prod` and `dev` read `shared` via `terraform_remote_state` (local backend
by default). **Apply order: `shared` → then `prod` and/or `dev`.**

## Topology

- **One shared ALB.** No custom domain yet, so environments are separated by
  listener port: **prod → `:80`**, **dev → `:8080`**. Each env owns its target
  group + listener; the ALB itself lives in `shared`.
- **prod** runs on ECS **Fargate Spot** (cost). Five services:
  | service | role | scaling signal |
  |---|---|---|
  | `api` | HTTP API (ALB) | ALB requests/target + CPU, 2→10 |
  | `worker-runs` | `NCB_WORKER_ROLE=runs` | **ncb.runs backlog per task** + CPU, 1→20 |
  | `worker-triggers` | `triggers` | CPU, 1→2 |
  | `worker-poller` | `poller` | **ncb.polls backlog per task**, 1→4 |
  | `worker-maintenance` | `refresher` (+ reaper) | **pinned to 1** (singleton), on-demand base |
- **dev** is one Spot instance behind the ALB on `:8080`, running both
  containers via docker-compose. `max_size` is a knob you raise to load-test.

### How scaling answers "1 workflow vs 500 workflows"

Worker scaling is driven by **queue backlog per task**, not per-user or per-flow.
A 1-minute Lambda (`modules/queue-metrics`) reads `LLEN`/`ZCARD` of the BullMQ
queues from Upstash's REST API and publishes `QueueDepth` to CloudWatch. The
`worker-runs` / `worker-poller` services target-track `QueueDepth / RunningTaskCount`:
backlog rises → tasks scale out → backlog drains → scale back in. So whether one
tenant fires 500 flows or 500 tenants fire one, the system reacts to total load.
The `api` scales independently on request rate.

## Prerequisites

1. **Upstash Redis** database → copy the `rediss://` URL and the REST URL + token.
2. **Neon Postgres** project → copy the `postgres://...?sslmode=require` URL.
3. `NCB_KEK` — base64 of 32 random bytes (`openssl rand -base64 32`). Must match
   the key used to encrypt existing connections.
4. (Optional) S3 backend bucket + DynamoDB lock table; then uncomment the
   `backend "s3"` blocks in each `versions.tf` and `terraform init -migrate-state`.

## Deploy

```bash
# 0. Shared platform (VPC, ALB, ECR) — once.
cd environments/shared && terraform init && terraform apply

# 1. Build + push images (single Dockerfile, two targets) to the shared ECR.
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REGION=us-east-1
REG=$ACCOUNT.dkr.ecr.$REGION.amazonaws.com
aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin $REG
SHA=$(git rev-parse --short HEAD)
docker build --target api    -t $REG/wishflow-api:prod-$SHA    .
docker build --target worker -t $REG/wishflow-worker:prod-$SHA .
docker push $REG/wishflow-api:prod-$SHA
docker push $REG/wishflow-worker:prod-$SHA

# 2. DB migrations against Neon (run once per schema change).
DATABASE_URL=<neon-url> pnpm --filter @ncb/db exec prisma migrate deploy

# 3. Prod (or dev).
cd ../prod
cp terraform.tfvars.example terraform.tfvars   # fill in
terraform init && terraform apply -var "image_tag=prod-$SHA"
# → outputs.api_url is the ALB URL to point Vercel at.
```

`dev` is the same flow with `image_tag=dev-$SHA` and the dev `terraform.tfvars`.
Shell into the dev box with `aws ssm start-session` (no SSH port is opened).

## Adding HTTPS / a domain later

Today the ALB is HTTP-only (no domain → no trusted ACM cert). When you have a
domain in Route53, switch to a single `:443` listener with an ACM cert and
**host-based** routing (`api.<domain>` → prod TG, `dev-api.<domain>` → dev TG),
then close `:80`/`:8080` on the ALB security group in `shared`. The target
groups and services don't change.

## Cost notes (Spot + credits)

- Everything compute is **Spot** (Fargate Spot for prod, EC2 Spot for dev).
  Workers drain gracefully on the 2-min interruption signal, and BullMQ retries
  - the reaper recover any interrupted run, so Spot reclamation is safe.
- **No NAT gateway** — tasks run in public subnets with locked-down security
  groups, saving ~$32/mo/AZ.
- One **shared ALB** instead of one per environment.
- `worker-maintenance` keeps a small **on-demand base** so the singleton
  refresher/reaper survive Spot reclamation.
