locals {
  worker_image      = "${local.shared.ecr_worker_repository_url}:${var.image_tag}"
  metrics_namespace = "Workflows/Queues-dev" # separate from prod so metrics don't collide

  common_env = {
    NODE_ENV         = "production"
    AWS_REGION       = var.aws_region
    ARTIFACTS_BUCKET = aws_s3_bucket.artifacts.bucket
  }
}

# The API runs on Lambda + API Gateway — see lambda.tf.

# ---------------- worker: singletons (role=all, pinned to 1) ----------------
# triggers + poller + refresher + reaper must not run as parallel copies, so
# this lane stays at exactly 1. It also does baseline runs work.
module "worker" {
  source = "../../modules/ecs-service"

  name         = "worker"
  name_prefix  = local.name_prefix
  region       = var.aws_region
  cluster_arn  = aws_ecs_cluster.main.arn
  cluster_name = aws_ecs_cluster.main.name
  image        = local.worker_image

  cpu           = 256
  memory        = 512
  desired_count = 1

  execution_role_arn = aws_iam_role.execution.arn
  task_role_arn      = aws_iam_role.task.arn
  subnet_ids         = local.shared.public_subnet_ids
  security_group_ids = [local.shared.dev_worker_sg_id]

  environment = merge(local.common_env, { NCB_WORKER_ROLE = "all" })
  secrets     = local.secret_arns
}

# ---------------- worker-runs: scalable execution lane ----------------
# role=runs only (no singletons), so it can scale freely on ncb.runs backlog —
# the same load-based mechanism prod uses. This is the dev worker scalability.
module "worker_runs" {
  source = "../../modules/ecs-service"

  name         = "worker-runs"
  name_prefix  = local.name_prefix
  region       = var.aws_region
  cluster_arn  = aws_ecs_cluster.main.arn
  cluster_name = aws_ecs_cluster.main.name
  image        = local.worker_image

  cpu           = 256
  memory        = 512
  desired_count = var.worker_runs_min
  min_count     = var.worker_runs_min
  max_count     = var.worker_runs_max
  cpu_target    = 65
  queue_backlog = {
    queue_name      = "ncb.runs"
    namespace       = local.metrics_namespace
    target_per_task = var.runs_backlog_per_task
  }

  execution_role_arn = aws_iam_role.execution.arn
  task_role_arn      = aws_iam_role.task.arn
  subnet_ids         = local.shared.public_subnet_ids
  security_group_ids = [local.shared.dev_worker_sg_id]

  environment = merge(local.common_env, { NCB_WORKER_ROLE = "runs" })
  secrets     = local.secret_arns
}
