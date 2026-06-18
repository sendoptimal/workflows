# Consume the shared platform layer (VPC, ALB, security groups, ECR).
# Apply `environments/shared` first. Uses a local backend by default — switch
# `backend`/`config` here and in shared/versions.tf together if you move to S3.
data "terraform_remote_state" "shared" {
  backend = "local"
  config = {
    path = "../shared/terraform.tfstate"
  }
}

locals {
  shared = data.terraform_remote_state.shared.outputs
}
