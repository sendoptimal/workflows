terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
  }

  # State backend wired up before first apply.
  # backend "s3" {
  #   bucket         = "ncb-tfstate"
  #   key            = "ncb/terraform.tfstate"
  #   region         = "us-east-1"
  #   dynamodb_table = "ncb-tfstate-lock"
  #   encrypt        = true
  # }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = "ncb"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

# ---------- Modules (skeleton — implement in Phase 5) ----------

# module "network" {
#   source      = "./modules/network"
#   environment = var.environment
#   vpc_cidr    = "10.0.0.0/16"
# }
#
# module "kms" {
#   source      = "./modules/kms"
#   environment = var.environment
# }
#
# module "secrets" {
#   source      = "./modules/secrets"
#   environment = var.environment
#   kms_key_arn = module.kms.kek_arn
# }
#
# module "rds" {
#   source            = "./modules/rds"
#   environment       = var.environment
#   vpc_id            = module.network.vpc_id
#   subnet_ids        = module.network.private_subnet_ids
#   engine_version    = "17"
#   kms_key_arn       = module.kms.rds_arn
# }
#
# module "elasticache" {
#   source       = "./modules/elasticache"
#   environment  = var.environment
#   vpc_id       = module.network.vpc_id
#   subnet_ids   = module.network.private_subnet_ids
#   engine       = "valkey"
#   engine_version = "8"
# }
#
# module "s3" {
#   source      = "./modules/s3"
#   environment = var.environment
#   kms_key_arn = module.kms.s3_arn
# }
#
# module "ecr" {
#   source = "./modules/ecr"
#   repos  = ["ncb-api", "ncb-worker", "ncb-web"]
# }
#
# module "ecs" {
#   source            = "./modules/ecs"
#   environment       = var.environment
#   vpc_id            = module.network.vpc_id
#   private_subnet_ids = module.network.private_subnet_ids
#   public_subnet_ids  = module.network.public_subnet_ids
# }
#
# module "alb" {
#   source            = "./modules/alb"
#   environment       = var.environment
#   vpc_id            = module.network.vpc_id
#   public_subnet_ids = module.network.public_subnet_ids
# }
#
# module "waf" {
#   source     = "./modules/waf"
#   alb_arn    = module.alb.arn
# }
#
# module "oidc_github" {
#   source     = "./modules/oidc-github"
#   repository = "<org>/ncb-w"
# }
