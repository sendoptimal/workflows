/**
 * Publishes BullMQ queue depth to CloudWatch so ECS can autoscale workers on
 * backlog. Runs on a 1-minute EventBridge schedule.
 *
 * "Depth" = immediate pending work = LLEN <q>:wait + ZCARD <q>:prioritized.
 * Delayed jobs (backoff/retry) are intentionally excluded — they're future
 * work, not current load, and scaling up for them would thrash.
 *
 * Uses the Upstash REST API (no VPC/Redis client needed). The AWS SDK v3 is
 * bundled in the Lambda Node 22 runtime, so this file has zero dependencies.
 */
import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';

const REST_URL = process.env.UPSTASH_REDIS_REST_URL;
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const NAMESPACE = process.env.METRIC_NAMESPACE ?? 'Workflows/Queues';
const PREFIX = process.env.BULLMQ_PREFIX ?? 'bull';
const QUEUES = (process.env.QUEUES ?? 'ncb.runs,ncb.polls,ncb.triggers')
  .split(',')
  .map((q) => q.trim())
  .filter(Boolean);

const cw = new CloudWatchClient({});

/** Run a single Redis command via the Upstash REST API. */
async function redis(cmd) {
  const res = await fetch(REST_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REST_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!res.ok) throw new Error(`upstash ${cmd[0]} → HTTP ${res.status}`);
  const body = await res.json();
  return typeof body.result === 'number' ? body.result : Number(body.result ?? 0);
}

async function depthFor(queue) {
  const base = `${PREFIX}:${queue}`;
  const [waiting, prioritized] = await Promise.all([
    redis(['LLEN', `${base}:wait`]),
    redis(['ZCARD', `${base}:prioritized`]),
  ]);
  return waiting + prioritized;
}

export const handler = async () => {
  const now = new Date();
  const data = [];
  for (const queue of QUEUES) {
    try {
      const depth = await depthFor(queue);
      data.push({
        MetricName: 'QueueDepth',
        Dimensions: [{ Name: 'QueueName', Value: queue }],
        Timestamp: now,
        Value: depth,
        Unit: 'Count',
      });
      console.log(`queue=${queue} depth=${depth}`);
    } catch (err) {
      // Don't fail the whole publish if one queue read errors.
      console.error(`failed to read depth for ${queue}: ${String(err)}`);
    }
  }
  if (data.length > 0) {
    await cw.send(new PutMetricDataCommand({ Namespace: NAMESPACE, MetricData: data }));
  }
  return { published: data.length };
};
