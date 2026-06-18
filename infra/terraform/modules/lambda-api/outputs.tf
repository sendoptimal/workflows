output "function_name" {
  value = aws_lambda_function.this.function_name
}

output "function_arn" {
  value = aws_lambda_function.this.arn
}

output "api_endpoint" {
  description = "Default API Gateway invoke URL (before custom domain DNS resolves)."
  value       = aws_apigatewayv2_stage.default.invoke_url
}

# CNAME your custom domain (e.g. api.nagasai.in) at this target.
output "domain_target" {
  value = aws_apigatewayv2_domain_name.this.domain_name_configuration[0].target_domain_name
}
