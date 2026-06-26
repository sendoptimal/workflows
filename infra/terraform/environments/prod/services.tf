locals {
  metrics_namespace = "Workflows/Queues"

  api_image    = "${local.shared.ecr_api_repository_url}:${var.image_tag}"
  worker_image = "${local.shared.ecr_worker_repository_url}:${var.image_tag}"

  api_base_url = "https://${local.shared.api_domain}"

  # Env shared by every task.
  common_env = merge({
    NODE_ENV         = "production"
    AWS_REGION       = var.aws_region
    ARTIFACTS_BUCKET = aws_s3_bucket.artifacts.bucket
  }, var.additional_env)
}

# The API runs on Lambda + API Gateway — see lambda.tf. Workers below.

# ---------------- worker: runs (CPU-heavy, scales on ncb.runs backlog) -------
module "worker_runs" {
  source = "../../modules/ecs-service"

  name         = "worker-runs"
  name_prefix  = local.name_prefix
  region       = var.aws_region
  cluster_arn  = aws_ecs_cluster.main.arn
  cluster_name = aws_ecs_cluster.main.name
  image        = local.worker_image

  cpu           = 512
  memory        = 1024
  desired_count = 1
  min_count     = 1
  max_count     = var.runs_max
  cpu_target    = 65
  queue_backlog = {
    queue_name      = "ncb.runs"
    namespace       = local.metrics_namespace
    target_per_task = var.runs_backlog_per_task
  }

  execution_role_arn = aws_iam_role.execution.arn
  task_role_arn      = aws_iam_role.task.arn
  subnet_ids         = local.shared.public_subnet_ids
  security_group_ids = [local.shared.prod_worker_sg_id]

  environment = merge(local.common_env, { NCB_WORKER_ROLE = "runs" })
  secrets     = local.secret_arns
}

# ---------------- worker: triggers (scheduler, steady) ----------------------
module "worker_triggers" {
  source = "../../modules/ecs-service"

  name         = "worker-triggers"
  name_prefix  = local.name_prefix
  region       = var.aws_region
  cluster_arn  = aws_ecs_cluster.main.arn
  cluster_name = aws_ecs_cluster.main.name
  image        = local.worker_image

  cpu           = 256
  memory        = 512
  desired_count = 1
  min_count     = 1
  max_count     = 2
  cpu_target    = 70

  execution_role_arn = aws_iam_role.execution.arn
  task_role_arn      = aws_iam_role.task.arn
  subnet_ids         = local.shared.public_subnet_ids
  security_group_ids = [local.shared.prod_worker_sg_id]

  environment = merge(local.common_env, { NCB_WORKER_ROLE = "triggers" })
  secrets     = local.secret_arns
}

# ---------------- worker: poller (scales on ncb.polls backlog) --------------
module "worker_poller" {
  source = "../../modules/ecs-service"

  name         = "worker-poller"
  name_prefix  = local.name_prefix
  region       = var.aws_region
  cluster_arn  = aws_ecs_cluster.main.arn
  cluster_name = aws_ecs_cluster.main.name
  image        = local.worker_image

  cpu           = 256
  memory        = 512
  desired_count = 1
  min_count     = 1
  max_count     = var.polls_max
  cpu_target    = 70
  queue_backlog = {
    queue_name      = "ncb.polls"
    namespace       = local.metrics_namespace
    target_per_task = 50
  }

  execution_role_arn = aws_iam_role.execution.arn
  task_role_arn      = aws_iam_role.task.arn
  subnet_ids         = local.shared.public_subnet_ids
  security_group_ids = [local.shared.prod_worker_sg_id]

  environment = merge(local.common_env, { NCB_WORKER_ROLE = "poller" })
  secrets     = local.secret_arns
}

# ---------------- worker: maintenance (refresher + reaper, SINGLETON) -------
# Pinned to exactly 1 task (no min/max → no autoscaling). The refresher's token
# refresh and the reaper's orphaned-run sweep must not run in parallel copies.
module "worker_maintenance" {
  source = "../../modules/ecs-service"

  name         = "worker-maintenance"
  name_prefix  = local.name_prefix
  region       = var.aws_region
  cluster_arn  = aws_ecs_cluster.main.arn
  cluster_name = aws_ecs_cluster.main.name
  image        = local.worker_image

  cpu           = 256
  memory        = 512
  desired_count = 1
  # On-demand base 1: this singleton should survive Spot reclamation.
  ondemand_base = 1

  execution_role_arn = aws_iam_role.execution.arn
  task_role_arn      = aws_iam_role.task.arn
  subnet_ids         = local.shared.public_subnet_ids
  security_group_ids = [local.shared.prod_worker_sg_id]

  environment = merge(local.common_env, { NCB_WORKER_ROLE = "refresher" })
  secrets     = local.secret_arns
}
