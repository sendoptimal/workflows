variable "name_prefix" {
  description = "Env-scoped prefix, e.g. 'workflows-prod'."
  type        = string
}

variable "name" {
  description = "Short name, e.g. 'api'."
  type        = string
  default     = "api"
}

variable "image_uri" {
  description = "ECR image URI:tag for the api-lambda target."
  type        = string
}

variable "environment" {
  description = "Lambda env vars (name => value). Includes the connection strings/secrets."
  type        = map(string)
  default     = {}
  sensitive   = true
}

variable "memory" {
  type    = number
  default = 1024
}

variable "timeout" {
  description = "Seconds. Keep <= the API Gateway 29s integration limit."
  type        = number
  default     = 29
}

variable "domain_name" {
  description = "Custom domain to map (e.g. api.nagasai.in)."
  type        = string
}

variable "certificate_arn" {
  description = "ACM cert (us-east-1) covering domain_name."
  type        = string
}

variable "log_retention_days" {
  type    = number
  default = 14
}
