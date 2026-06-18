resource "aws_ecs_cluster" "main" {
  name = local.name_prefix

  # Container Insights publishes ECS/ContainerInsights RunningTaskCount, which
  # the worker backlog-per-task autoscaling math divides by.
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name       = aws_ecs_cluster.main.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]

  default_capacity_provider_strategy {
    capacity_provider = "FARGATE_SPOT"
    weight            = 1
  }
}
