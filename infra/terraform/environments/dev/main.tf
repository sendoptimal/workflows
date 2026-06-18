data "aws_caller_identity" "current" {}

# Latest Amazon Linux 2023 AMI (x86_64) via the public SSM parameter.
data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

# ---------------- Secrets (SSM SecureString, fetched by user-data at boot) ----------------

locals {
  secret_values = {
    REDIS_URL          = var.redis_url
    DATABASE_URL       = var.database_url
    NCB_KEK            = var.ncb_kek
    BETTER_AUTH_SECRET = var.better_auth_secret
  }
}

resource "aws_ssm_parameter" "secret" {
  for_each = local.secret_values
  name     = "${local.ssm_prefix}/${each.key}"
  type     = "SecureString"
  value    = each.value
}

# ---------------- Artifacts bucket ----------------

resource "aws_s3_bucket" "artifacts" {
  bucket = "${local.name_prefix}-artifacts"
}

resource "aws_s3_bucket_public_access_block" "artifacts" {
  bucket                  = aws_s3_bucket.artifacts.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "artifacts" {
  bucket = aws_s3_bucket.artifacts.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# ---------------- Instance role (ECR pull, SSM secrets + Session Manager, S3) ----------------

resource "aws_iam_role" "instance" {
  name = "${local.name_prefix}-instance"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ecr_read" {
  role       = aws_iam_role.instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly"
}

# Session Manager — shell access without opening SSH to the world.
resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "instance" {
  name = "secrets-and-artifacts"
  role = aws_iam_role.instance.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["ssm:GetParameter", "ssm:GetParameters"]
        Resource = [for p in aws_ssm_parameter.secret : p.arn]
      },
      {
        Effect    = "Allow"
        Action    = ["kms:Decrypt"]
        Resource  = "*"
        Condition = { StringEquals = { "kms:ViaService" = "ssm.${var.aws_region}.amazonaws.com" } }
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.artifacts.arn}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.artifacts.arn
      },
    ]
  })
}

resource "aws_iam_instance_profile" "instance" {
  name = "${local.name_prefix}-instance"
  role = aws_iam_role.instance.name
}

# ---------------- Launch template + Spot ASG ----------------

locals {
  registry     = "${data.aws_caller_identity.current.account_id}.dkr.ecr.${var.aws_region}.amazonaws.com"
  api_image    = "${local.shared.ecr_api_repository_url}:${var.image_tag}"
  worker_image = "${local.shared.ecr_worker_repository_url}:${var.image_tag}"

  user_data = base64encode(templatefile("${path.module}/userdata.sh.tftpl", {
    region       = var.aws_region
    registry     = local.registry
    api_image    = local.api_image
    worker_image = local.worker_image
    ssm_prefix   = local.ssm_prefix
    bucket       = aws_s3_bucket.artifacts.bucket
    web_origin   = var.web_origin
    base_url     = local.dev_base_url
  }))
}

resource "aws_launch_template" "dev" {
  name_prefix   = "${local.name_prefix}-"
  image_id      = data.aws_ssm_parameter.al2023.value
  instance_type = var.instance_type
  user_data     = local.user_data

  iam_instance_profile {
    arn = aws_iam_instance_profile.instance.arn
  }

  vpc_security_group_ids = [local.shared.dev_sg_id]

  # 100% Spot for cost.
  instance_market_options {
    market_type = "spot"
  }

  metadata_options {
    http_tokens   = "required" # IMDSv2
    http_endpoint = "enabled"
  }

  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      volume_size = var.root_volume_size
      volume_type = "gp3"
    }
  }

  tag_specifications {
    resource_type = "instance"
    tags          = { Name = local.name_prefix }
  }

  # New user-data / image tag → new template version → ASG instance refresh.
  update_default_version = true
}

resource "aws_autoscaling_group" "dev" {
  name                = local.name_prefix
  min_size            = var.min_size
  max_size            = var.max_size
  desired_capacity    = var.min_size
  vpc_zone_identifier = local.shared.public_subnet_ids
  target_group_arns   = [aws_lb_target_group.dev.arn]
  health_check_type   = "EC2"

  launch_template {
    id      = aws_launch_template.dev.id
    version = "$Latest"
  }

  # Roll instances when the launch template changes (new image/config).
  instance_refresh {
    strategy = "Rolling"
    preferences {
      min_healthy_percentage = 0 # single-instance dev: replace in place
    }
  }

  tag {
    key                 = "Name"
    value               = local.name_prefix
    propagate_at_launch = true
  }
}

# ---------------- Dev routing on the shared ALB (dev port, default :8080) ----------------

resource "aws_lb_target_group" "dev" {
  name        = local.name_prefix
  port        = 80 # the instance publishes the API container on host :80
  protocol    = "HTTP"
  vpc_id      = local.shared.vpc_id
  target_type = "instance"

  health_check {
    path                = "/healthz"
    port                = "traffic-port"
    matcher             = "200"
    interval            = 30
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_listener" "dev" {
  load_balancer_arn = local.shared.alb_arn
  port              = local.shared.dev_listener_port
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.dev.arn
  }
}
