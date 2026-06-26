variable "name_prefix" {
  description = "Env-scoped prefix, e.g. 'workflows-prod'."
  type        = string
}

variable "upstash_rest_url" {
  description = "Upstash Redis REST endpoint (https://...upstash.io)."
  type        = string
}

variable "upstash_rest_token" {
  description = "Upstash Redis REST token."
  type        = string
  sensitive   = true
}

variable "namespace" {
  description = "CloudWatch metric namespace. Must match what the ECS queue scaling policies read."
  type        = string
  default     = "Workflows/Queues"
}

variable "queues" {
  description = "Comma-separated BullMQ queue names to publish depth for."
  type        = string
  default     = "ncb.runs,ncb.polls,ncb.triggers"
}

variable "bullmq_prefix" {
  description = "BullMQ key prefix."
  type        = string
  default     = "bull"
}

variable "schedule_expression" {
  description = "How often to publish depth."
  type        = string
  default     = "rate(1 minute)"
}
