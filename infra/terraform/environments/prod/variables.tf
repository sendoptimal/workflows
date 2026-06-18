variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "project" {
  type    = string
  default = "wishflow"
}

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "image_tag" {
  description = "Image tag the services run. CI pushes this mutable channel tag ('prod') plus an immutable 'prod-<sha>', then force-redeploys. Override with a pinned 'prod-<sha>' for rollbacks."
  type        = string
  default     = "prod"
}

variable "web_origin" {
  description = "Vercel frontend origin, used for OAuth popup redirects (NEXT_PUBLIC_APP_URL)."
  type        = string
}

# ---- Connection strings & secrets (paste from Upstash / Neon consoles) ----

variable "redis_url" {
  description = "Upstash Redis connection string (rediss://...)."
  type        = string
  sensitive   = true
}

variable "database_url" {
  description = "Neon Postgres connection string (postgres://...?sslmode=require)."
  type        = string
  sensitive   = true
}

variable "ncb_kek" {
  description = "Base64-encoded 32-byte key-encryption key (must match what encrypted existing connections)."
  type        = string
  sensitive   = true
}

variable "better_auth_secret" {
  description = "Better Auth signing secret."
  type        = string
  sensitive   = true
}

variable "upstash_rest_url" {
  description = "Upstash REST endpoint for the queue-depth metric Lambda."
  type        = string
}

variable "upstash_rest_token" {
  description = "Upstash REST token for the queue-depth metric Lambda."
  type        = string
  sensitive   = true
}

variable "additional_secrets" {
  description = "Extra secret env vars injected into every service (name => value). E.g. OAuth client secrets."
  type        = map(string)
  default     = {}
  sensitive   = true
}

variable "additional_env" {
  description = "Extra plain env vars injected into every service (name => value)."
  type        = map(string)
  default     = {}
}

# ---- Sizing / scaling knobs ----

variable "api_ondemand_base" {
  description = "On-demand task floor for the API (rides through Spot reclamation). 0 = pure Spot."
  type        = number
  default     = 0
}

variable "runs_max" {
  description = "Max worker-runs tasks under load."
  type        = number
  default     = 20
}

variable "runs_backlog_per_task" {
  description = "Target ncb.runs backlog per worker-runs task before scaling out."
  type        = number
  default     = 100
}

variable "polls_max" {
  type    = number
  default = 4
}
