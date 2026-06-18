output "vpc_id" {
  value = aws_vpc.main.id
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id
}

output "prod_worker_sg_id" {
  value = aws_security_group.prod_worker.id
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

output "api_domain" {
  value = var.api_domain
}

output "dev_api_domain" {
  value = var.dev_api_domain
}

output "acm_certificate_arn" {
  value = aws_acm_certificate.main.arn
}

# Add these CNAME records at your registrar (nagasai.in) to issue the cert.
output "acm_validation_records" {
  description = "DNS records to create at your registrar to validate the TLS cert."
  value = [
    for o in aws_acm_certificate.main.domain_validation_options : {
      for_domain = o.domain_name
      name       = o.resource_record_name
      type       = o.resource_record_type
      value      = o.resource_record_value
    }
  ]
}

output "github_deploy_role_arn" {
  description = "Set this as the AWS_DEPLOY_ROLE_ARN GitHub secret."
  value       = aws_iam_role.github_deploy.arn
}

output "account_id" {
  value = local.acct
}
