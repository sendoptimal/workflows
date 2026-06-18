# Prod API: Lambda (container image) behind API Gateway HTTP API at
# api.nagasai.in. Secrets are passed as Lambda env vars (encrypted at rest);
# CI updates the function code via `lambda update-function-code`.
module "api" {
  source = "../../modules/lambda-api"

  name_prefix     = local.name_prefix
  image_uri       = local.api_image
  domain_name     = local.shared.api_domain
  certificate_arn = local.shared.acm_certificate_arn

  environment = merge(local.common_env, local.secret_values, {
    API_PORT            = "8080"
    API_HOST            = "0.0.0.0"
    NCB_PUBLIC_BASE_URL = local.api_base_url
    BETTER_AUTH_URL     = local.api_base_url
    NEXT_PUBLIC_APP_URL = var.web_origin
  })
}
