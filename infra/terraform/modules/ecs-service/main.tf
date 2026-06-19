terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.70" }
  }
}

locals {
  full_name = "${var.name_prefix}-${var.name}"
  autoscale = var.min_count != null && var.max_count != null

  port_mappings = var.container_port == null ? [] : [{
    containerPort = var.container_port
    protocol      = "tcp"
  }]

  container = merge({
    name         = var.name
    image        = var.image
    essential    = true
    stopTimeout  = var.stop_timeout
    portMappings = local.port_mappings
    environment  = [for k, v in var.environment : { name = k, value = v }]
    secrets      = [for k, v in var.secrets : { name = k, valueFrom = v }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.this.name
        "awslogs-region"        = var.region
        "awslogs-stream-prefix" = var.name
      }
    }
    # Omit `command` entirely when unset so we don't emit "command": null,
    # which the ECS API rejects.
  }, var.command == null ? {} : { command = var.command })
}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/ecs/${local.full_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_ecs_task_definition" "this" {
  family                   = local.full_name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.cpu
  memory                   = var.memory
  execution_role_arn       = var.execution_role_arn
  task_role_arn            = var.task_role_arn
  container_definitions    = jsonencode([local.container])
}

resource "aws_ecs_service" "this" {
  name            = local.full_name
  cluster         = var.cluster_arn
  task_definition = aws_ecs_task_definition.this.arn
  desired_count   = var.desired_count

  # Fargate Spot for cost; an optional on-demand base keeps a floor of tasks
  # alive through Spot reclamation events.
  dynamic "capacity_provider_strategy" {
    for_each = var.ondemand_base > 0 ? [1] : []
    content {
      capacity_provider = "FARGATE"
      base              = var.ondemand_base
      weight            = 0
    }
  }
  capacity_provider_strategy {
    capacity_provider = "FARGATE_SPOT"
    weight            = var.spot_weight
  }

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = var.security_group_ids
    assign_public_ip = var.assign_public_ip
  }

  dynamic "load_balancer" {
    for_each = var.alb_target_group_arn == null ? [] : [1]
    content {
      target_group_arn = var.alb_target_group_arn
      container_name   = var.name
      container_port   = var.container_port
    }
  }

  health_check_grace_period_seconds = var.alb_target_group_arn == null ? null : var.health_check_grace

  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  enable_execute_command = true
  propagate_tags         = "SERVICE"

  lifecycle {
    # Autoscaling owns desired_count once the service exists.
    ignore_changes = [desired_count]
  }
}

# ---------------- Autoscaling ----------------

resource "aws_appautoscaling_target" "this" {
  count              = local.autoscale ? 1 : 0
  max_capacity       = var.max_count
  min_capacity       = var.min_count
  resource_id        = "service/${var.cluster_name}/${aws_ecs_service.this.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"
}

resource "aws_appautoscaling_policy" "cpu" {
  count              = local.autoscale && var.cpu_target != null ? 1 : 0
  name               = "${local.full_name}-cpu"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.this[0].resource_id
  scalable_dimension = aws_appautoscaling_target.this[0].scalable_dimension
  service_namespace  = aws_appautoscaling_target.this[0].service_namespace

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
    target_value       = var.cpu_target
    scale_in_cooldown  = 120
    scale_out_cooldown = 30
  }
}

# API: scale on ALB requests handled per task.
resource "aws_appautoscaling_policy" "requests" {
  count              = local.autoscale && var.request_target != null ? 1 : 0
  name               = "${local.full_name}-requests"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.this[0].resource_id
  scalable_dimension = aws_appautoscaling_target.this[0].scalable_dimension
  service_namespace  = aws_appautoscaling_target.this[0].service_namespace

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ALBRequestCountPerTarget"
      resource_label         = "${var.alb_arn_suffix}/${var.tg_arn_suffix}"
    }
    target_value       = var.request_target
    scale_in_cooldown  = 120
    scale_out_cooldown = 30
  }
}

# Workers: scale on queue backlog PER TASK = QueueDepth / RunningTaskCount.
# This is the core "scale on concurrency & load" signal — adding tasks drains
# the backlog, which drives the metric back toward target.
resource "aws_appautoscaling_policy" "queue" {
  count              = local.autoscale && var.queue_backlog != null ? 1 : 0
  name               = "${local.full_name}-backlog"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.this[0].resource_id
  scalable_dimension = aws_appautoscaling_target.this[0].scalable_dimension
  service_namespace  = aws_appautoscaling_target.this[0].service_namespace

  target_tracking_scaling_policy_configuration {
    target_value       = var.queue_backlog.target_per_task
    scale_in_cooldown  = 180
    scale_out_cooldown = 30

    customized_metric_specification {
      metrics {
        id          = "depth"
        return_data = false
        metric_stat {
          stat = "Average"
          metric {
            namespace   = var.queue_backlog.namespace
            metric_name = "QueueDepth"
            dimensions {
              name  = "QueueName"
              value = var.queue_backlog.queue_name
            }
          }
        }
      }
      metrics {
        id          = "tasks"
        return_data = false
        metric_stat {
          stat = "Average"
          metric {
            namespace   = "ECS/ContainerInsights"
            metric_name = "RunningTaskCount"
            dimensions {
              name  = "ClusterName"
              value = var.cluster_name
            }
            dimensions {
              name  = "ServiceName"
              value = aws_ecs_service.this.name
            }
          }
        }
      }
      metrics {
        id    = "backlog_per_task"
        label = "BacklogPerTask"
        # depth / running tasks. If tasks is 0/missing, CloudWatch yields no data
        # point and target tracking simply doesn't act — no divide-by-zero issue.
        expression  = "depth / tasks"
        return_data = true
      }
    }
  }
}
