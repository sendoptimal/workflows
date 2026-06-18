# Publishes dev's ncb.runs depth to CloudWatch (dev-scoped namespace) so the
# dev worker-runs service can scale on backlog, same as prod.
module "queue_metrics" {
  source = "../../modules/queue-metrics"

  name_prefix        = local.name_prefix
  upstash_rest_url   = var.upstash_rest_url
  upstash_rest_token = var.upstash_rest_token
  namespace          = local.metrics_namespace
  queues             = "ncb.runs"
}
