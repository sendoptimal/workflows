output "vpc_id" {
  value = aws_vpc.main.id
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id
}

output "alb_arn" {
  value = aws_lb.main.arn
}

output "alb_arn_suffix" {
  value = aws_lb.main.arn_suffix
}

output "alb_dns_name" {
  value = aws_lb.main.dns_name
}

output "alb_sg_id" {
  value = aws_security_group.alb.id
}

output "prod_api_sg_id" {
  value = aws_security_group.prod_api.id
}

output "prod_worker_sg_id" {
  value = aws_security_group.prod_worker.id
}

output "dev_api_sg_id" {
  value = aws_security_group.dev_api.id
}

output "dev_worker_sg_id" {
  value = aws_security_group.dev_worker.id
}

output "ecr_api_repository_url" {
  value = aws_ecr_repository.api.repository_url
}

output "ecr_worker_repository_url" {
  value = aws_ecr_repository.worker.repository_url
}

output "prod_listener_port" {
  value = var.prod_listener_port
}

output "dev_listener_port" {
  value = var.dev_listener_port
}

output "github_deploy_role_arn" {
  description = "Set this as the AWS_DEPLOY_ROLE_ARN GitHub secret."
  value       = aws_iam_role.github_deploy.arn
}

output "account_id" {
  value = local.acct
}
