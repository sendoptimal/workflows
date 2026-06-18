variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "project" {
  type    = string
  default = "wishflow"
}

variable "image_tag" {
  description = "Container image tag to run (CI pushes dev-<sha>; 'dev' = latest dev build)."
  type        = string
  default     = "dev"
}

# The api service autoscales on CPU between these bounds (raise the max to
# load-test for yourself). The worker service is pinned to 1 (role=all has the
# singleton refresher/reaper), so it has no scaling knob.
variable "api_min_count" {
  type    = number
  default = 1
}

variable "api_max_count" {
  type    = number
  default = 3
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
