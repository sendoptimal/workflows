import { describe, it, expect } from 'vitest';
import { awsJson, awsRest } from '../aws.js';

interface Capture {
  url?: string;
  init?: { headers?: Record<string, string>; body?: string };
}

function fakeFetch(cap: Capture, status: number, responseBody: unknown) {
  return ((url: string, init?: { headers?: Record<string, string>; body?: string }) => {
    cap.url = url;
    cap.init = init;
    const text = JSON.stringify(responseBody);
    return Promise.resolve({
      status,
      headers: {},
      text: () => Promise.resolve(text),
      json: () => Promise.resolve(responseBody),
      bytes: () => Promise.resolve(new Uint8Array()),
    });
  }) as unknown as Parameters<typeof awsJson>[0]['fetch'];
}

const connection = {
  kind: 'sigv4' as const,
  fields: {
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
  },
};

describe('awsJson() request wiring', () => {
  it('Comprehend: correct host, target, json-1.1 content-type, signed Authorization', async () => {
    const cap: Capture = {};
    await awsJson({
      fetch: fakeFetch(cap, 200, { Sentiment: 'POSITIVE' }),
      connection,
      service: 'comprehend',
      target: 'Comprehend_20171127.DetectSentiment',
      payload: { Text: 'hi', LanguageCode: 'en' },
      provider: 'AWS Comprehend',
      action: 'detect sentiment',
    });
    expect(cap.url).toBe('https://comprehend.us-east-1.amazonaws.com/');
    const h = cap.init?.headers ?? {};
    expect(h['Content-Type']).toBe('application/x-amz-json-1.1');
    expect(h['X-Amz-Target']).toBe('Comprehend_20171127.DetectSentiment');
    expect(h.Authorization).toContain('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/');
    expect(h.Authorization).toContain('/us-east-1/comprehend/aws4_request');
    // host + the two signed extra headers + x-amz-date, sorted.
    expect(h.Authorization).toContain('SignedHeaders=content-type;host;x-amz-date;x-amz-target');
    expect(cap.init?.body).toBe('{"Text":"hi","LanguageCode":"en"}');
  });

  it('SQS: uses json-1.0 content-type and AmazonSQS target on the sqs host', async () => {
    const cap: Capture = {};
    await awsJson({
      fetch: fakeFetch(cap, 200, { MessageId: 'm-1' }),
      connection,
      service: 'sqs',
      jsonVersion: '1.0',
      target: 'AmazonSQS.SendMessage',
      payload: { QueueUrl: 'https://sqs.us-east-1.amazonaws.com/1/q', MessageBody: 'x' },
      provider: 'AWS SQS',
      action: 'send message',
    });
    expect(cap.url).toBe('https://sqs.us-east-1.amazonaws.com/');
    const h = cap.init?.headers ?? {};
    expect(h['Content-Type']).toBe('application/x-amz-json-1.0');
    expect(h['X-Amz-Target']).toBe('AmazonSQS.SendMessage');
    expect(h.Authorization).toContain('/us-east-1/sqs/aws4_request');
  });

  it('region override changes both the host and the SigV4 scope', async () => {
    const cap: Capture = {};
    await awsJson({
      fetch: fakeFetch(cap, 200, {}),
      connection, // connection region is us-east-1
      service: 'comprehend',
      target: 'Comprehend_20171127.DetectSentiment',
      payload: { Text: 'hi', LanguageCode: 'en' },
      region: 'eu-west-1',
      provider: 'AWS Comprehend',
      action: 'detect sentiment',
    });
    expect(cap.url).toBe('https://comprehend.eu-west-1.amazonaws.com/');
    expect(cap.init?.headers?.Authorization).toContain('/eu-west-1/comprehend/aws4_request');
  });

  it('awsRest (Lambda) builds the invocations path, json content-type, signed', async () => {
    const cap: Capture = {};
    const res = await awsRest({
      fetch: fakeFetch(cap, 200, { ok: true }),
      connection,
      service: 'lambda',
      method: 'POST',
      path: '/2015-03-31/functions/my-fn/invocations',
      query: 'Qualifier=PROD',
      body: '{"a":1}',
      contentType: 'application/json',
      extraHeaders: { 'x-amz-invocation-type': 'RequestResponse' },
      provider: 'AWS Lambda',
      action: 'invoke',
    });
    expect(cap.url).toBe(
      'https://lambda.us-east-1.amazonaws.com/2015-03-31/functions/my-fn/invocations?Qualifier=PROD',
    );
    const h = cap.init?.headers ?? {};
    expect(h['Content-Type']).toBe('application/json');
    expect(h['X-Amz-Invocation-Type'] ?? h['x-amz-invocation-type']).toBe('RequestResponse');
    expect(h.Authorization).toContain('/us-east-1/lambda/aws4_request');
    // x-amz-invocation-type must be part of the signature.
    expect(h.Authorization).toContain('x-amz-invocation-type');
    expect(res.status).toBe(200);
  });

  it('Lambda invoke by ARN keeps single-encoding in the URL (canonical double-encodes for signing)', async () => {
    const cap: Capture = {};
    const arn = 'arn:aws:lambda:us-east-1:123456789012:function:foo';
    await awsRest({
      fetch: fakeFetch(cap, 200, { ok: true }),
      connection,
      service: 'lambda',
      method: 'POST',
      path: `/2015-03-31/functions/${encodeURIComponent(arn)}/invocations`,
      body: '{}',
      contentType: 'application/json',
      provider: 'AWS Lambda',
      action: 'invoke',
    });
    // URL sent to AWS keeps the single-encoded ARN (colons as %3A)…
    expect(cap.url).toContain(
      'functions/arn%3Aaws%3Alambda%3Aus-east-1%3A123456789012%3Afunction%3Afoo/invocations',
    );
    // …and is NOT double-encoded in the wire URL.
    expect(cap.url).not.toContain('%253A');
    expect(cap.init?.headers?.Authorization).toContain('/us-east-1/lambda/aws4_request');
  });

  it('surfaces an AWS JSON error message on non-2xx', async () => {
    const cap: Capture = {};
    await expect(
      awsJson({
        fetch: fakeFetch(cap, 400, {
          __type: 'com.amazonaws.comprehend#TextSizeLimitExceededException',
          message: 'Input text is too large',
        }),
        connection,
        service: 'comprehend',
        target: 'Comprehend_20171127.DetectSentiment',
        payload: { Text: 'x', LanguageCode: 'en' },
        provider: 'AWS Comprehend',
        action: 'detect sentiment',
      }),
    ).rejects.toThrow(/Input text is too large/);
  });
});
