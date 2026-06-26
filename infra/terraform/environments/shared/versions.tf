terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.70" }
  }

  # backend "s3" {
  #   bucket = "workflows-tfstate"
  #   key    = "shared/terraform.tfstate"
  #   region = "us-east-1"
  # }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project   = var.project
      Scope     = "shared"
      ManagedBy = "terraform"
    }
  }
}
