output "dev_url" {
  description = "Dev API URL on the shared ALB (dev listener port)."
  value       = local.dev_base_url
}

output "asg_name" {
  value = aws_autoscaling_group.dev.name
}

output "artifacts_bucket" {
  value = aws_s3_bucket.artifacts.bucket
}

output "connect_hint" {
  description = "Open a shell on the dev box (no SSH port needed)."
  value       = "aws ssm start-session --target <instance-id>  # find id: aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names ${aws_autoscaling_group.dev.name}"
}
