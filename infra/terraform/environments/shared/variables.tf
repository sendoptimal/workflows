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

# Listener ports on the single shared ALB. Environments are separated by port
# (no custom domain): prod on 80, dev on 8080.
variable "prod_listener_port" {
  type    = number
  default = 80
}

variable "dev_listener_port" {
  type    = number
  default = 8080
}

# ---- GitHub Actions OIDC (keyless CI deploys) ----

variable "github_repo" {
  description = "owner/repo allowed to assume the deploy role."
  type        = string
  default     = "NagaSai6/wishflow"
}

variable "create_github_oidc_provider" {
  description = "Create the GitHub OIDC provider. Set false if one already exists in the account."
  type        = bool
  default     = true
}

variable "github_oidc_provider_arn" {
  description = "ARN of an existing GitHub OIDC provider (used only when create_github_oidc_provider = false)."
  type        = string
  default     = ""
}
