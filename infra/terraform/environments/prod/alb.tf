# Prod target group + listener on the SHARED ALB (prod port, default :80).
# The ALB itself lives in the shared layer; prod only owns its routing.

resource "aws_lb_target_group" "api" {
  name        = "${local.name_prefix}-api"
  port        = 4000
  protocol    = "HTTP"
  vpc_id      = local.shared.vpc_id
  target_type = "ip" # Fargate awsvpc tasks register by IP

  health_check {
    path                = "/healthz"
    matcher             = "200"
    interval            = 30
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }

  deregistration_delay = 30
}

resource "aws_lb_listener" "api" {
  load_balancer_arn = local.shared.alb_arn
  port              = local.shared.prod_listener_port
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}
