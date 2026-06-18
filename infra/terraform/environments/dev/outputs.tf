output "dev_url" {
  description = "Dev API URL on the shared ALB (dev listener port)."
  value       = local.dev_base_url
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.main.name
}

output "artifacts_bucket" {
  value = aws_s3_bucket.artifacts.bucket
}
