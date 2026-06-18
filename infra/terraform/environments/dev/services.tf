locals {
  api_image    = "${local.shared.ecr_api_repository_url}:${var.image_tag}"
  worker_image = "${local.shared.ecr_worker_repository_url}:${var.image_tag}"

  common_env = {
    NODE_ENV         = "production"
    AWS_REGION       = var.aws_region
    ARTIFACTS_BUCKET = aws_s3_bucket.artifacts.bucket
  }
}

# ---------------- API (behind the shared ALB dev listener) ----------------
module "api" {
  source = "../../modules/ecs-service"

  name         = "api"
  name_prefix  = local.name_prefix
  region       = var.aws_region
  cluster_arn  = aws_ecs_cluster.main.arn
  cluster_name = aws_ecs_cluster.main.name
  image        = local.api_image

  container_port       = 4000
  cpu                  = 256
  memory               = 512
  desired_count        = var.api_min_count
  min_count            = var.api_min_count
  max_count            = var.api_max_count
  cpu_target           = 60
  alb_target_group_arn = aws_lb_target_group.api.arn
  health_check_grace   = 60

  execution_role_arn = aws_iam_role.execution.arn
  task_role_arn      = aws_iam_role.task.arn
  subnet_ids         = local.shared.public_subnet_ids
  security_group_ids = [local.shared.dev_api_sg_id]

  environment = merge(local.common_env, {
    API_PORT            = "4000"
    API_HOST            = "0.0.0.0"
    NCB_PUBLIC_BASE_URL = local.dev_base_url
    BETTER_AUTH_URL     = local.dev_base_url
    NEXT_PUBLIC_APP_URL = var.web_origin
  })
  secrets = local.secret_arns
}

# ---------------- Worker (NCB_WORKER_ROLE=all, SINGLETON) ----------------
# Pinned to 1 task (no min/max). role=all includes the refresher + reaper, which
# must not run in parallel copies. For prod-style per-role scaling, use prod.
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
