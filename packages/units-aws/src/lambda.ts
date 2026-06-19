/**
 * AWS Lambda — Invoke (REST protocol).
 *
 * POSTs the raw JSON event to
 *   /2015-03-31/functions/{FunctionName}/invocations[?Qualifier=…]
 * on `lambda.{region}.amazonaws.com`. The response body is the function's raw
 * output. A *function* error (thrown inside the handler) returns HTTP 200 with
 * an `X-Amz-Function-Error` header — distinct from an *invocation* error (4xx/5xx,
 * raised by assertOk in awsRest). We surface both clearly.
 *
 * Docs: https://docs.aws.amazon.com/lambda/latest/api/API_Invoke.html
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { awsRest, regionInput } from './aws.js';

export const invokeFunction = defineUnit({
  key: 'lambda_invoke',
  displayName: 'Lambda: Invoke Function',
  description: 'Invoke an AWS Lambda function with a JSON payload and get its result.',
  category: 'data',
  version: 1,
  auth: { type: 'sigv4', required: true },
  inputs: z.object({
    function_name: z.string().min(1).meta({
      title: 'Function',
      description: 'Lambda function name, ARN, or partial ARN.',
    }),
    payload: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Payload',
      description: 'JSON event passed to the function (the handler receives this as the event).',
    }),
    invocation_type: z
      .enum(['RequestResponse', 'Event', 'DryRun'])
      .default('RequestResponse')
      .meta({
        title: 'Invocation Type',
        description:
          'RequestResponse waits for the result; Event fires and forgets; DryRun validates only.',
      }),
    qualifier: z.string().optional().meta({
      title: 'Version / Alias',
      description: 'Optional function version or alias to invoke (e.g. PROD or 3).',
    }),
    region: regionInput,
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const name = encodeURIComponent(ctx.inputs.function_name);
    const query = ctx.inputs.qualifier
      ? `Qualifier=${encodeURIComponent(ctx.inputs.qualifier)}`
      : '';
    const res = await awsRest({
      fetch: ctx.fetch,
      connection: ctx.connection,
      service: 'lambda',
      method: 'POST',
      path: `/2015-03-31/functions/${name}/invocations`,
      query,
      body: JSON.stringify(ctx.inputs.payload ?? {}),
      contentType: 'application/json',
      extraHeaders: { 'x-amz-invocation-type': ctx.inputs.invocation_type },
      region: ctx.inputs.region,
      provider: 'AWS Lambda',
      action: 'invoke function',
    });

    // Parse the function's output (may be empty for Event/DryRun).
    let payload: unknown = res.text;
    if (res.text) {
      try {
        payload = JSON.parse(res.text);
      } catch {
        /* non-JSON output — return the raw string */
      }
    }
    // A function-level error rides a 200 with this header.
    const functionError =
      res.headers['x-amz-function-error'] ?? res.headers['X-Amz-Function-Error'];
    if (functionError) {
      const detail = typeof payload === 'string' ? payload : JSON.stringify(payload);
      throw new Error(`AWS Lambda function returned an error (${functionError}): ${detail}`);
    }
    return {
      statusCode: res.status,
      executedVersion: res.headers['x-amz-executed-version'] ?? null,
      payload,
    };
  },
});

export const lambdaUnits = [invokeFunction] as const;
