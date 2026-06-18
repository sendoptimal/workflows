# Consume the shared platform layer (VPC, ALB, security groups, ECR).
# Apply `environments/shared` first.
data "terraform_remote_state" "shared" {
  backend = "local"
  config = {
    path = "../shared/terraform.tfstate"
  }
}

locals {
  shared      = data.terraform_remote_state.shared.outputs
  name_prefix = "${var.project}-dev"
  ssm_prefix  = "/${var.project}-dev"

  dev_base_url = "http://${local.shared.alb_dns_name}:${local.shared.dev_listener_port}"
}
