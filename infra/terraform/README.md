# NCB Terraform

AWS-only infrastructure. Phase 0 is **skeleton** — no resources are created yet.

## Layout (target)

```
infra/terraform/
├── main.tf
├── variables.tf
├── outputs.tf
└── modules/
    ├── network/       VPC, subnets (public + private), NAT, route tables
    ├── kms/           KEKs: rds, s3, secrets, app-data (envelope encryption)
    ├── secrets/       Secrets Manager entries (DB password, OAuth secrets, KMS local key)
    ├── rds/           Postgres 17 in private subnets, multi-AZ in prod
    ├── elasticache/   Valkey 8 in private subnets
    ├── s3/            Uploads bucket, run-logs bucket, exports bucket — KMS encrypted
    ├── ecr/           Repos: ncb-api, ncb-worker, ncb-web
    ├── ecs/           Fargate cluster + task defs + per-task IAM (least privilege)
    ├── alb/           ALB with TLS, listener rules to ECS services
    ├── waf/           WAFv2 web ACL attached to ALB (managed + custom rules)
    └── oidc-github/   IAM role for GitHub Actions to assume via OIDC (no static keys)
```

## Why we don't apply yet

- ECS task definitions need real container images, which need `apps/*` to build successfully (Phase 1+).
- Secrets need real OAuth client IDs/secrets to inject.
- Without those, applying creates AWS bills with no working software.

## Phase 5 will

1. Implement each module above.
2. Set up the S3 backend + DynamoDB lock table (`scripts/bootstrap-tfstate.sh`).
3. Wire `.github/workflows/deploy.yml` to assume the OIDC role and run `terraform apply` on tagged releases.
4. Verify least-privilege IAM per task role and WAF rules block the OWASP managed rule set.
