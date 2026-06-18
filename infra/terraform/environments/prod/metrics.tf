# Publishes ncb.runs / ncb.polls depth to CloudWatch every minute so the worker
# services can scale on backlog-per-task. Namespace must match local.metrics_namespace.
module "queue_metrics" {
  source = "../../modules/queue-metrics"

  name_prefix        = local.name_prefix
  upstash_rest_url   = var.upstash_rest_url
  upstash_rest_token = var.upstash_rest_token
  namespace          = local.metrics_namespace
  queues             = "ncb.runs,ncb.polls"
}
