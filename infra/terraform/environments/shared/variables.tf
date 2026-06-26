variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "project" {
  type    = string
  default = "workflows"
}

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

# Hostnames on the single shared ALB. One HTTPS :443 listener routes by host:
# api_domain → prod, dev_api_domain → dev. Both covered by one ACM cert.
variable "api_domain" {
  type    = string
  default = "api.nagasai.in"
}

variable "dev_api_domain" {
  type    = string
  default = "dev-api.nagasai.in"
}

# ---- GitHub Actions OIDC (keyless CI deploys) ----

variable "github_repo" {
  description = "owner/repo allowed to assume the deploy role."
  type        = string
  default     = "NagaSai6/workflows"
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
