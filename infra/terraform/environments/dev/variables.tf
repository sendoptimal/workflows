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

variable "instance_type" {
  description = "Spot instance type for the dev box."
  type        = string
  default     = "t3.small"
}

# Single instance by default. Bump max_size to load-test scaling for yourself;
# the ASG registers every instance into the dev ALB target group.
variable "min_size" {
  type    = number
  default = 1
}

variable "max_size" {
  type    = number
  default = 1
}

variable "root_volume_size" {
  type    = number
  default = 20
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
