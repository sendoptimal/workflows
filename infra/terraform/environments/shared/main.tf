# Shared platform layer: the one VPC, worker security groups, the API TLS
# certificate, the container registry, and the GitHub OIDC deploy role —
# consumed by both the dev and prod stacks via terraform_remote_state.
# Apply this FIRST. (The API runs on Lambda + API Gateway, so there is no ALB.)

locals {
  name = var.project # clean, unprefixed names for shared resources
}

# ---------------- Network (public subnets only, no NAT for cost) ----------------

data "aws_availability_zones" "available" {
  state = "available"
}

resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "${local.name}-vpc" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
  tags   = { Name = "${local.name}-igw" }
}

resource "aws_subnet" "public" {
  count                   = 2
  vpc_id                  = aws_vpc.main.id
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, count.index)
  availability_zone       = data.aws_availability_zones.available.names[count.index]
  map_public_ip_on_launch = true
  tags                    = { Name = "${local.name}-public-${count.index}" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
  tags = { Name = "${local.name}-public-rt" }
}

resource "aws_route_table_association" "public" {
  count          = 2
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

# ---------------- Security groups (workers only; the API is Lambda, no VPC/SG) ----------------

# Prod worker tasks — egress only, no inbound.
resource "aws_security_group" "prod_worker" {
  name        = "${local.name}-prod-worker"
  description = "Prod worker tasks: egress only"
  vpc_id      = aws_vpc.main.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = { Name = "${local.name}-prod-worker" }
}

# Dev worker tasks — no inbound, egress only.
resource "aws_security_group" "dev_worker" {
  name        = "${local.name}-dev-worker"
  description = "Dev worker tasks: egress only"
  vpc_id      = aws_vpc.main.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = { Name = "${local.name}-dev-worker" }
}

# ---------------- TLS certificate for the API Gateway custom domains ----------------
# One cert covers api.nagasai.in (prod) + dev-api.nagasai.in (dev). DNS
# validation; nagasai.in is registered outside Route53, so Terraform creates the
# cert in PENDING_VALIDATION and exports the records to add at your registrar
# (see acm_validation_records output). It issues automatically once they resolve.
# Regional API Gateway requires the cert in THIS region (us-east-1) — fine here.
#
# IMPORTANT: the API Gateway custom domains (in the prod/dev stacks) require this
# cert to be ISSUED. So: apply shared → add the validation records → wait for
# ACM "Issued" → then apply prod/dev.
resource "aws_acm_certificate" "main" {
  domain_name               = var.api_domain
  subject_alternative_names = [var.dev_api_domain]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# ---------------- Container registry (one repo per image, tags differ by env) ----------------

resource "aws_ecr_repository" "api" {
  name                 = "${local.name}-api"
  image_tag_mutability = "MUTABLE"
  force_delete         = true # allow `terraform destroy` even with images present
  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_repository" "worker" {
  name                 = "${local.name}-worker"
  image_tag_mutability = "MUTABLE"
  force_delete         = true # allow `terraform destroy` even with images present
  image_scanning_configuration {
    scan_on_push = true
  }
}

locals {
  ecr_lifecycle = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Expire untagged images after 14 days"
      selection    = { tagStatus = "untagged", countType = "sinceImagePushed", countUnit = "days", countNumber = 14 }
      action       = { type = "expire" }
    }]
  })
}

resource "aws_ecr_lifecycle_policy" "api" {
  repository = aws_ecr_repository.api.name
  policy     = local.ecr_lifecycle
}

resource "aws_ecr_lifecycle_policy" "worker" {
  repository = aws_ecr_repository.worker.name
  policy     = local.ecr_lifecycle
}
