# Dev API: Lambda + API Gateway HTTP API at dev-api.nagasai.in.
module "api" {
  source = "../../modules/lambda-api"

  name_prefix     = local.name_prefix
  image_uri       = "${local.shared.ecr_api_repository_url}:${var.image_tag}"
  domain_name     = local.shared.dev_api_domain
  certificate_arn = local.shared.acm_certificate_arn

  environment = merge(local.common_env, local.secret_values, {
    API_PORT            = "8080"
    API_HOST            = "0.0.0.0"
    NCB_PUBLIC_BASE_URL = local.dev_base_url
    BETTER_AUTH_URL     = local.dev_base_url
    NEXT_PUBLIC_APP_URL = var.web_origin
  })
}
