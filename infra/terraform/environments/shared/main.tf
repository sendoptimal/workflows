# Shared platform layer: the one VPC, the one ALB, security groups, and the
# container registry — consumed by both the dev and prod stacks via
# terraform_remote_state. Apply this FIRST.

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

# ---------------- Security groups ----------------

resource "aws_security_group" "alb" {
  name        = "${local.name}-alb"
  description = "Public ingress to the shared ALB (prod :${var.prod_listener_port}, dev :${var.dev_listener_port})"
  vpc_id      = aws_vpc.main.id

  ingress {
    description = "prod listener"
    from_port   = var.prod_listener_port
    to_port     = var.prod_listener_port
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    description = "dev listener"
    from_port   = var.dev_listener_port
    to_port     = var.dev_listener_port
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = { Name = "${local.name}-alb" }
}

# Prod API tasks — only the ALB may reach :4000 (the container port).
resource "aws_security_group" "prod_api" {
  name        = "${local.name}-prod-api"
  description = "Prod API tasks: ALB to :4000"
  vpc_id      = aws_vpc.main.id

  ingress {
    description     = "From ALB"
    from_port       = 4000
    to_port         = 4000
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = { Name = "${local.name}-prod-api" }
}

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

# Dev API tasks — only the ALB may reach :4000 (the Fargate container port).
resource "aws_security_group" "dev_api" {
  name        = "${local.name}-dev-api"
  description = "Dev API tasks: ALB to :4000"
  vpc_id      = aws_vpc.main.id

  ingress {
    description     = "From ALB"
    from_port       = 4000
    to_port         = 4000
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = { Name = "${local.name}-dev-api" }
}

# Dev worker tasks — no inbound, egress only (mirrors prod worker isolation).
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

# ---------------- Shared ALB ----------------

resource "aws_lb" "main" {
  name               = "${local.name}-alb"
  load_balancer_type = "application"
  internal           = false
  security_groups    = [aws_security_group.alb.id]
  subnets            = aws_subnet.public[*].id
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
