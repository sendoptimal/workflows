import { describe, it, expect } from 'vitest';
import { sendMessage, receiveMessages, deleteMessage } from '../sqs.js';

interface Capture {
  url?: string;
  init?: { headers?: Record<string, string>; body?: string };
}

function fakeFetch(cap: Capture, responseBody: unknown = {}) {
  return ((url: string, init?: { headers?: Record<string, string>; body?: string }) => {
    cap.url = url;
    cap.init = init;
    return Promise.resolve({
      status: 200,
      headers: {},
      text: () => Promise.resolve(JSON.stringify(responseBody)),
      json: () => Promise.resolve(responseBody),
      bytes: () => Promise.resolve(new Uint8Array()),
    });
  }) as never;
}

// Connection default region is us-east-1; the queues below live in eu-west-1.
const connection = {
  kind: 'sigv4' as const,
  fields: {
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
  },
};

const EU_QUEUE = 'https://sqs.eu-west-1.amazonaws.com/123456789012/orders';

type RunFn = (ctx: { fetch: unknown; connection: unknown; inputs: unknown }) => Promise<unknown>;
const run = (unit: { run: unknown }): RunFn => unit.run as RunFn;

describe('SQS targets the QueueUrl region, not the connection default', () => {
  it('SendMessage signs + sends to the queue URL host region', async () => {
    const cap: Capture = {};
    await run(sendMessage)({
      fetch: fakeFetch(cap, { MessageId: 'm-1' }),
      connection,
      inputs: { queue_url: EU_QUEUE, message_body: 'hi' },
    });
    expect(cap.url).toBe('https://sqs.eu-west-1.amazonaws.com/');
    expect(cap.init?.headers?.Authorization).toContain('/eu-west-1/sqs/aws4_request');
  });

  it('ReceiveMessages uses the queue URL region', async () => {
    const cap: Capture = {};
    await run(receiveMessages)({
      fetch: fakeFetch(cap, { Messages: [] }),
      connection,
      inputs: { queue_url: EU_QUEUE, max_messages: 1, wait_time_seconds: 0 },
    });
    expect(cap.url).toBe('https://sqs.eu-west-1.amazonaws.com/');
    expect(cap.init?.headers?.Authorization).toContain('/eu-west-1/sqs/aws4_request');
  });

  it('DeleteMessage uses the queue URL region', async () => {
    const cap: Capture = {};
    await run(deleteMessage)({
      fetch: fakeFetch(cap),
      connection,
      inputs: { queue_url: EU_QUEUE, receipt_handle: 'rh' },
    });
    expect(cap.init?.headers?.Authorization).toContain('/eu-west-1/sqs/aws4_request');
  });

  it('an explicit region override still wins over the queue URL', async () => {
    const cap: Capture = {};
    await run(sendMessage)({
      fetch: fakeFetch(cap, { MessageId: 'm-1' }),
      connection,
      inputs: { queue_url: EU_QUEUE, message_body: 'hi', region: 'ap-south-1' },
    });
    expect(cap.url).toBe('https://sqs.ap-south-1.amazonaws.com/');
    expect(cap.init?.headers?.Authorization).toContain('/ap-south-1/sqs/aws4_request');
  });
});
