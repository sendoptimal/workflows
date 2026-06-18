output "api_url" {
  description = "Public API base URL — point the Vercel frontend at this."
  value       = local.api_base_url
}

output "alb_dns_name" {
  value = local.shared.alb_dns_name
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.main.name
}

output "artifacts_bucket" {
  value = aws_s3_bucket.artifacts.bucket
}
