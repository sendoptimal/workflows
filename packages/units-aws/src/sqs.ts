/**
 * Amazon SQS units (AWS JSON protocol, `application/x-amz-json-1.0`).
 *
 * SQS switched its default wire protocol from query/XML to AWS JSON in 2023.
 * Requests POST to the service host `sqs.{region}.amazonaws.com/` (the QueueUrl
 * goes in the body, not the path) with `X-Amz-Target: AmazonSQS.<Operation>`.
 * Docs: https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { awsJson, regionInput } from './aws.js';

const SQS_SERVICE = 'sqs';

/**
 * A QueueUrl embeds the queue's region in its host
 * (`https://sqs.{region}.amazonaws.com/{account}/{name}`). Send/Receive/Delete
 * must hit that region's endpoint, which may differ from the connection's
 * default — so we derive the region from the URL. An explicit region override
 * still wins; if neither resolves, awsJson falls back to the connection region.
 */
function regionFromQueueUrl(url: string): string | undefined {
  return /^https?:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com/i.exec(url)?.[1];
}

/** Region precedence: explicit override → QueueUrl host → (connection default). */
function resolveRegion(override: string | undefined, queueUrl: string): string | undefined {
  const trimmed = override?.trim();
  // An empty/whitespace override defers to the URL (mirrors awsJson's region logic).
  if (trimmed && trimmed.length > 0) return trimmed;
  return regionFromQueueUrl(queueUrl);
}

function sqs(connection: unknown, fetch: Parameters<typeof awsJson>[0]['fetch'], region?: string) {
  return (target: string, payload: unknown, action: string) =>
    awsJson({
      fetch,
      connection,
      service: SQS_SERVICE,
      jsonVersion: '1.0',
      target: `AmazonSQS.${target}`,
      payload,
      region,
      provider: 'AWS SQS',
      action,
    });
}

const queueUrlInput = z.string().min(1).meta({
  title: 'Queue URL',
  description: 'The SQS queue URL, e.g. https://sqs.us-east-1.amazonaws.com/123456789012/MyQueue.',
});

export const sendMessage = defineUnit({
  key: 'sqs_send_message',
  displayName: 'SQS: Send Message',
  description: 'Send a message to an SQS queue.',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  inputs: z.object({
    queue_url: queueUrlInput,
    message_body: z.string().min(1).meta({
      title: 'Message Body',
      description: 'The message payload (any UTF-8 string, e.g. JSON).',
    }),
    delay_seconds: z.number().int().min(0).max(900).optional().meta({
      title: 'Delay (seconds)',
      description: 'Delay delivery of this message by 0–900 seconds.',
    }),
    message_group_id: z.string().optional().meta({
      title: 'Message Group ID',
      description: 'Required for FIFO queues — messages in the same group are ordered.',
    }),
    message_deduplication_id: z.string().optional().meta({
      title: 'Deduplication ID',
      description: 'Optional FIFO dedupe token (if content-based dedupe is off).',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = {
      QueueUrl: ctx.inputs.queue_url,
      MessageBody: ctx.inputs.message_body,
    };
    if (ctx.inputs.delay_seconds !== undefined) payload.DelaySeconds = ctx.inputs.delay_seconds;
    if (ctx.inputs.message_group_id) payload.MessageGroupId = ctx.inputs.message_group_id;
    if (ctx.inputs.message_deduplication_id) {
      payload.MessageDeduplicationId = ctx.inputs.message_deduplication_id;
    }
    return await sqs(
      ctx.connection,
      ctx.fetch,
      resolveRegion(ctx.inputs.region, ctx.inputs.queue_url),
    )('SendMessage', payload, 'send message');
  },
});

export const receiveMessages = defineUnit({
  key: 'sqs_receive_messages',
  displayName: 'SQS: Receive Messages',
  description: 'Receive up to 10 messages from an SQS queue (long-polling supported).',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  inputs: z.object({
    queue_url: queueUrlInput,
    max_messages: z.number().int().min(1).max(10).default(1).meta({
      title: 'Max Messages',
      description: 'Maximum number of messages to return (1–10).',
    }),
    wait_time_seconds: z.number().int().min(0).max(20).default(0).meta({
      title: 'Wait Time (seconds)',
      description: 'Long-poll wait time, 0–20 seconds (0 = short poll).',
    }),
    visibility_timeout: z.number().int().min(0).max(43200).optional().meta({
      title: 'Visibility Timeout (seconds)',
      description: 'How long received messages are hidden from other consumers.',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = {
      QueueUrl: ctx.inputs.queue_url,
      MaxNumberOfMessages: ctx.inputs.max_messages,
      WaitTimeSeconds: ctx.inputs.wait_time_seconds,
      // Surface all message + system attributes in the output.
      MessageSystemAttributeNames: ['All'],
      MessageAttributeNames: ['All'],
    };
    if (ctx.inputs.visibility_timeout !== undefined) {
      payload.VisibilityTimeout = ctx.inputs.visibility_timeout;
    }
    return await sqs(
      ctx.connection,
      ctx.fetch,
      resolveRegion(ctx.inputs.region, ctx.inputs.queue_url),
    )('ReceiveMessage', payload, 'receive messages');
  },
});

export const deleteMessage = defineUnit({
  key: 'sqs_delete_message',
  displayName: 'SQS: Delete Message',
  description: 'Delete a message from a queue after processing it (using its receipt handle).',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  inputs: z.object({
    queue_url: queueUrlInput,
    receipt_handle: z.string().min(1).meta({
      title: 'Receipt Handle',
      description: 'The receipt handle from a received message (not the message ID).',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    await sqs(ctx.connection, ctx.fetch, resolveRegion(ctx.inputs.region, ctx.inputs.queue_url))(
      'DeleteMessage',
      { QueueUrl: ctx.inputs.queue_url, ReceiptHandle: ctx.inputs.receipt_handle },
      'delete message',
    );
    return { ok: true };
  },
});

export const getQueueUrl = defineUnit({
  key: 'sqs_get_queue_url',
  displayName: 'SQS: Get Queue URL',
  description: 'Look up a queue URL by its name.',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  retry: { maxAttempts: 3, backoffMs: 300 },
  inputs: z.object({
    queue_name: z.string().min(1).meta({
      title: 'Queue Name',
      description: 'The name of the queue (e.g. MyQueue or MyQueue.fifo).',
    }),
    account_id: z.string().optional().meta({
      title: 'Queue Owner Account ID',
      description: 'Optional — the AWS account ID that owns the queue, if not yours.',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const payload: Record<string, unknown> = { QueueName: ctx.inputs.queue_name };
    if (ctx.inputs.account_id) payload.QueueOwnerAWSAccountId = ctx.inputs.account_id;
    return await sqs(ctx.connection, ctx.fetch, ctx.inputs.region)(
      'GetQueueUrl',
      payload,
      'get queue URL',
    );
  },
});

export const sqsUnits = [sendMessage, receiveMessages, deleteMessage, getQueueUrl] as const;
