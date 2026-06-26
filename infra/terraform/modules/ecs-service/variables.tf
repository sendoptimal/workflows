variable "name" {
  description = "Short service name, e.g. 'api' or 'worker-runs'. Combined with name_prefix for resources."
  type        = string
}

variable "name_prefix" {
  description = "Env-scoped prefix, e.g. 'workflows-prod'."
  type        = string
}

variable "region" {
  type = string
}

variable "cluster_arn" {
  type = string
}

variable "cluster_name" {
  description = "Cluster name — needed for the RunningTaskCount dimension in queue autoscaling."
  type        = string
}

variable "image" {
  description = "Full container image URI including tag."
  type        = string
}

variable "command" {
  description = "Container command override (null = image default)."
  type        = list(string)
  default     = null
}

variable "cpu" {
  description = "Task CPU units (256 = 0.25 vCPU)."
  type        = number
  default     = 256
}

variable "memory" {
  description = "Task memory (MiB)."
  type        = number
  default     = 512
}

variable "container_port" {
  description = "Port the container listens on (null for workers — no inbound)."
  type        = number
  default     = null
}

variable "environment" {
  description = "Plain environment variables (name => value)."
  type        = map(string)
  default     = {}
}

variable "secrets" {
  description = "Secret env vars (name => SSM parameter ARN). Injected by the ECS agent."
  type        = map(string)
  default     = {}
}

variable "execution_role_arn" {
  type = string
}

variable "task_role_arn" {
  type = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "security_group_ids" {
  type = list(string)
}

variable "assign_public_ip" {
  description = "true when tasks run in public subnets (cost: avoids NAT)."
  type        = bool
  default     = true
}

variable "desired_count" {
  type    = number
  default = 1
}

variable "spot_weight" {
  description = "FARGATE_SPOT weight in the capacity-provider strategy."
  type        = number
  default     = 1
}

variable "ondemand_base" {
  description = "Minimum tasks pinned to on-demand FARGATE (0 = pure Spot)."
  type        = number
  default     = 0
}

variable "alb_target_group_arn" {
  description = "Attach the service to this ALB target group (null for workers)."
  type        = string
  default     = null
}

variable "health_check_grace" {
  description = "Seconds the ALB health check is ignored after task start."
  type        = number
  default     = 0
}

# ---- Autoscaling (all optional; omit min/max to pin desired_count) ----

variable "min_count" {
  type    = number
  default = null
}

variable "max_count" {
  type    = number
  default = null
}

variable "cpu_target" {
  description = "Target-tracking CPU utilization %% (null = no CPU policy)."
  type        = number
  default     = null
}

variable "request_target" {
  description = "ALB requests-per-target target for the API (null = off). Requires alb_target_group_arn + alb_arn_suffix."
  type        = number
  default     = null
}

variable "alb_arn_suffix" {
  description = "ALB arn_suffix, required for request-count scaling."
  type        = string
  default     = null
}

variable "tg_arn_suffix" {
  description = "Target group arn_suffix, required for request-count scaling."
  type        = string
  default     = null
}

variable "queue_backlog" {
  description = "Scale on queue backlog-per-task. {queue_name, namespace, target_per_task}."
  type = object({
    queue_name      = string
    namespace       = string
    target_per_task = number
  })
  default = null
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "stop_timeout" {
  description = "Grace period (s) for the container to drain on SIGTERM before SIGKILL. Matched to NCB_SHUTDOWN_GRACE_MS."
  type        = number
  default     = 30
}
