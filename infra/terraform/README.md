# Workflows infrastructure (Terraform)

AWS hosts the **API (Lambda + API Gateway)** and the **workers (ECS Fargate Spot)**.
Frontend is on Vercel; Redis is **Upstash**; Postgres is **Neon** (both referenced —
you create them in their consoles and paste connection strings into `terraform.tfvars`).
All images are built from the repo's root `Dockerfile`.

## Layout

```
modules/
  lambda-api/     API as a container Lambda + API Gateway HTTP API + custom domain
  ecs-service/    A worker as a Fargate Spot service (+ autoscaling)
  queue-metrics/  Lambda publishing BullMQ queue depth → CloudWatch (drives worker scaling)
environments/
  shared/   VPC, worker SGs, API TLS cert (ACM), ECR repos, GitHub OIDC deploy role   ← apply first
  prod/     api Lambda (api.nagasai.in) + 4 dedicated worker-role ECS services
  dev/      api Lambda (dev-api.nagasai.in) + worker(all) singleton + scalable worker-runs
```

`prod`/`dev` read `shared` via `terraform_remote_state` (local backend). **No ALB.**

## Architecture

- **API → Lambda** (container image; Fastify runs unchanged behind the AWS Lambda
  Web Adapter) **+ API Gateway HTTP API + custom domain.** Runs outside any VPC →
  reaches Upstash/Neon over the internet, no NAT. Scales automatically on concurrency.
- **Workers → ECS Fargate Spot.** No inbound, egress-only SGs. BullMQ stays as-is
  (persistent consumers, the reliability layer we built).
- **One ACM cert** in `shared` covers `api.nagasai.in` + `dev-api.nagasai.in`.

### prod workers (each a dedicated, independently-scaling service)

| service              | role                 | replicas       | scaling signal                  |
| -------------------- | -------------------- | -------------- | ------------------------------- |
| `worker-runs`        | `runs`               | 1→20           | **ncb.runs backlog/task** + CPU |
| `worker-triggers`    | `triggers`           | 1→2            | CPU                             |
| `worker-poller`      | `poller`             | 1→4            | **ncb.polls backlog/task**      |
| `worker-maintenance` | `refresher`+`reaper` | **1 (pinned)** | singletons — not scaled         |

### dev workers

| service       | role   | replicas                                                     |
| ------------- | ------ | ------------------------------------------------------------ | ------------------------- |
| `worker`      | `all`  | **1 (pinned)** — triggers/poller/refresher/reaper singletons |
| `worker-runs` | `runs` | 1→`worker_runs_max`                                          | **ncb.runs backlog/task** |

Dev gets the same load-based worker scaling as prod, via a dev-scoped metric
namespace (`Workflows/Queues-dev`) so dev/prod metrics never collide.

## First deploy (order matters)

```bash
# 1. Shared (VPC, ECR, OIDC role, ACM cert request).
cd environments/shared && terraform init && terraform apply
terraform output github_deploy_role_arn      # → GitHub secret AWS_DEPLOY_ROLE_ARN
terraform output acm_validation_records       # → add at your registrar to ISSUE the cert
```

**At your registrar (nagasai.in):** add the `acm_validation_records` CNAME(s) and
wait until the cert shows **Issued** in ACM. The API Gateway custom domains require
an issued cert, so don't apply prod/dev before then.

```bash
# 2. GitHub repo → Settings → Environments: create "prod" and "dev", each with
#    AWS_DEPLOY_ROLE_ARN and DATABASE_URL secrets.

# 3. Seed images: run Actions → Deploy → (env). It builds+pushes the api + worker
#    images to ECR. The lambda/ecs update steps "skip — not created yet" on this
#    first run; that's expected (Terraform creates them next from these images).

# 4. Apply the environment (creates the Lambda from the pushed image + ECS workers).
cd ../dev && cp terraform.tfvars.example terraform.tfvars   # fill in
terraform init && terraform apply
terraform output api_domain_target            # → CNAME dev-api.nagasai.in at this

# 5. Re-run Actions → Deploy → (env). Now it updates the live Lambda + services.
```

After that, **every push to `main` auto-deploys prod**; dev is `workflow_dispatch`.
Point the Vercel frontend at `https://api.nagasai.in` (prod) / `https://dev-api.nagasai.in` (dev).

## CI/CD (`.github/workflows/deploy.yml`)

Keyless OIDC. On push to `main` (prod) or manual dispatch (dev):

1. **`checks`** — format/lint/typecheck/test/contracts/build. Deploy is gated on these.
2. **`deploy`** — build+push `api` (Lambda image) and `worker` images to ECR,
   `prisma migrate deploy` against Neon, then **`lambda update-function-code`** for
   the API and **`ecs update-service --force-new-deployment`** for the workers.

## Notes

- **Neon pooling:** the Lambda API can fan out to many concurrent invocations —
  use Neon's **pooled** connection string (`...-pooler.neon.tech`) for `database_url`.
- **Secrets:** workers get them via SSM injection; the Lambda gets them as
  (encrypted-at-rest) env vars. Both from the same `terraform.tfvars`.
- **Rollback:** per stack, `terraform apply ... || terraform destroy ...`. Tear down
  order is **dev/prod before shared** (they depend on it). ECR/S3 have
  force-delete/destroy so teardown never gets stuck on images/objects.
- **Cost:** API scales to zero (Lambda); only the worker tasks are always-on
  (Fargate Spot, a few $/mo). No ALB, no NAT.
