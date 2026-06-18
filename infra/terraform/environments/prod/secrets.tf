# Secrets live in SSM Parameter Store (SecureString, encrypted with the default
# aws/ssm KMS key). The ECS task execution role is granted read on exactly these
# parameter ARNs; the agent injects them as env vars at task start so plaintext
# never lands in the task definition.

locals {
  secret_values = merge(
    {
      REDIS_URL          = var.redis_url
      DATABASE_URL       = var.database_url
      NCB_KEK            = var.ncb_kek
      BETTER_AUTH_SECRET = var.better_auth_secret
    },
    var.additional_secrets,
  )
}

resource "aws_ssm_parameter" "secret" {
  for_each = local.secret_values
  name     = "/${local.name_prefix}/${each.key}"
  type     = "SecureString"
  value    = each.value
}

locals {
  # name => SSM ARN, in the shape the ecs-service module's `secrets` var wants.
  secret_arns = { for k, p in aws_ssm_parameter.secret : k => p.arn }
}
