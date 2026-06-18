output "api_url" {
  description = "Public API base URL — point the Vercel frontend at this."
  value       = local.api_base_url
}

# CNAME api.nagasai.in at this API Gateway target.
output "api_domain_target" {
  value = module.api.domain_target
}

output "api_gateway_endpoint" {
  description = "Default API Gateway URL (works before the custom-domain CNAME resolves)."
  value       = module.api.api_endpoint
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.main.name
}

output "artifacts_bucket" {
  value = aws_s3_bucket.artifacts.bucket
}
