variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "project" {
  type    = string
  default = "workflows"
}

variable "image_tag" {
  description = "Container image tag to run (CI pushes dev-<sha>; 'dev' = latest dev build)."
  type        = string
  default     = "dev"
}

# The API is Lambda (scales automatically on concurrency — no knob). The worker
# RUNS lane autoscales on ncb.runs backlog between these bounds; raise the max to
# load-test scaling for yourself. The singleton worker lane stays pinned at 1.
variable "worker_runs_min" {
  type    = number
  default = 1
}

variable "worker_runs_max" {
  type    = number
  default = 4
}

variable "runs_backlog_per_task" {
  description = "Target ncb.runs backlog per worker-runs task before scaling out."
  type        = number
  default     = 100
}

variable "web_origin" {
  description = "Frontend origin for OAuth redirects (NEXT_PUBLIC_APP_URL)."
  type        = string
  default     = "http://localhost:3000"
}

# ---- Connection strings & secrets (Upstash / Neon) ----

variable "redis_url" {
  type      = string
  sensitive = true
}

variable "database_url" {
  type      = string
  sensitive = true
}

variable "ncb_kek" {
  type      = string
  sensitive = true
}

variable "better_auth_secret" {
  type      = string
  sensitive = true
}

# Upstash REST endpoint + token — used by the queue-depth metric Lambda that
# drives dev worker-runs autoscaling.
variable "upstash_rest_url" {
  type = string
}

variable "upstash_rest_token" {
  type      = string
  sensitive = true
}
