/**
 * Bedrock Converse client for the first-party AI node.
 *
 * Calls `POST https://bedrock-runtime.{region}.amazonaws.com/model/{modelId}/converse`,
 * SigV4-signed with Workflows's OWN Bedrock credentials (read from the worker env,
 * NOT a user connection — this is a managed/first-party node). Reuses the audited
 * SigV4 signer from `@ncb/units-aws` (its canonical-path fix is what lets the
 * model id — which contains `.` and `:` — sign correctly in the request path).
 *
 * Model is server-side config so we can A/B DeepSeek vs Qwen without touching the
 * node UI: default `us.deepseek.v3-2-v1:0` (us-east-1 cross-region profile),
 * override with WORKFLOWS_AI_MODEL_ID.
 *
 * Docs: https://docs.aws.amazon.com/bedrock/latest/userguide/model-parameters-deepseek.html
 */
import { env } from 'node:process';
import { assertOk } from '@ncb/sdk';
import type { SafeFetch, UsageRecord } from '@ncb/sdk';
import { signRequest } from '@ncb/units-aws';

const DEFAULT_MODEL = 'us.deepseek.v3-2-v1:0';
const DEFAULT_REGION = 'us-east-1';
/** Bedrock caps DeepSeek quality above 8,192 output tokens. */
const MAX_OUTPUT_TOKENS = 8192;

/** Per-1M-token prices (USD) for cost metering; unknown models meter tokens only. */
const PRICES: Record<string, { in: number; out: number }> = {
  'us.deepseek.v3-2-v1:0': { in: 0.62, out: 1.85 },
  'us.deepseek.r1-v1:0': { in: 0.55, out: 2.0 },
  'qwen.qwen3-vl-235b-a22b': { in: 0.53, out: 2.66 },
};

interface PlatformBedrock {
  region: string;
  modelId: string;
  credentials: { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
}

/** Workflows's managed Bedrock credentials, from the worker environment. */
function platformBedrock(): PlatformBedrock {
  const accessKeyId = env.WORKFLOWS_BEDROCK_ACCESS_KEY_ID;
  const secretAccessKey = env.WORKFLOWS_BEDROCK_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error(
      'AI by Workflows is not configured. Set WORKFLOWS_BEDROCK_ACCESS_KEY_ID and ' +
        'WORKFLOWS_BEDROCK_SECRET_ACCESS_KEY on the worker.',
    );
  }
  const sessionToken = env.WORKFLOWS_BEDROCK_SESSION_TOKEN;
  return {
    region: env.WORKFLOWS_BEDROCK_REGION ?? DEFAULT_REGION,
    modelId: env.WORKFLOWS_AI_MODEL_ID ?? DEFAULT_MODEL,
    credentials: { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) },
  };
}

/** Remove DeepSeek-R1-style reasoning so only the answer is returned/stored. */
export function stripThinking(s: string): string {
  return s.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** Parse a JSON object from model text: strip reasoning, unwrap code fences, slice braces. */
export function parseJsonLoose(s: string): unknown {
  const cleaned = stripThinking(s);
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  const candidate = (fenced?.[1] ?? cleaned).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  const json = start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
  return JSON.parse(json);
}

export interface ConverseInput {
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
  action: string;
}

interface AiCtx {
  fetch: SafeFetch;
  recordUsage: (usage: UsageRecord) => void;
}

/**
 * Call Bedrock Converse with Workflows's platform creds; returns the assistant
 * text (reasoning stripped) and meters tokens/cost via ctx.recordUsage.
 */
export async function converse(ctx: AiCtx, input: ConverseInput): Promise<string> {
  const cfg = platformBedrock();
  const host = `bedrock-runtime.${cfg.region}.amazonaws.com`;
  const path = `/model/${encodeURIComponent(cfg.modelId)}/converse`;
  const body = JSON.stringify({
    system: [{ text: input.system }],
    messages: [{ role: 'user', content: [{ text: input.user }] }],
    inferenceConfig: {
      temperature: input.temperature,
      maxTokens: Math.min(input.maxTokens, MAX_OUTPUT_TOKENS),
    },
  });
  const auth = signRequest({
    method: 'POST',
    host,
    path,
    query: '',
    body,
    region: cfg.region,
    service: 'bedrock-runtime',
    credentials: cfg.credentials,
    headers: { 'content-type': 'application/json' },
  });
  const res = await ctx.fetch(`https://${host}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth },
    body,
  });
  await assertOk(res, { provider: 'AI by Workflows', action: input.action });
  const json = await res.json<{
    output?: { message?: { content?: { text?: string }[] } };
    usage?: { inputTokens?: number; outputTokens?: number };
  }>();

  const inputTokens = json.usage?.inputTokens ?? 0;
  const outputTokens = json.usage?.outputTokens ?? 0;
  const price = PRICES[cfg.modelId];
  ctx.recordUsage({
    tokensIn: inputTokens,
    tokensOut: outputTokens,
    model: cfg.modelId,
    ...(price
      ? { costUsd: (inputTokens / 1e6) * price.in + (outputTokens / 1e6) * price.out }
      : {}),
  });

  const text = (json.output?.message?.content ?? [])
    .map((b: { text?: string }) => b.text ?? '')
    .join('');
  return stripThinking(text);
}
