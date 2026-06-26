/**
 * AI by Workflows — one first-party AI node, three actions:
 *   - Generate : free-text out (draft replies, rewrite, summarize)
 *   - Extract  : structured fields out (lead, task, fields) — each becomes a variable
 *   - Classify : pick a category (route/branch)
 *
 * No `auth` — this is a managed node powered by Workflows's Bedrock (see bedrock.ts);
 * usage is metered via ctx.recordUsage. Content fields accept {{ }} variables from
 * previous steps (the engine interpolates them before run()).
 */
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';
import { converse, parseJsonLoose, type ConverseInput } from './bedrock.js';
import {
  classifySystem,
  dataBlock,
  extractSystem,
  generateSystem,
  type Category,
  type ExtractField,
} from './prompts.js';

type Ctx = Parameters<Parameters<typeof defineUnit>[0]['run']>[0];

/** Run converse; if the output isn't valid JSON, retry once with a stricter nudge. */
async function converseJson(ctx: Ctx, opts: ConverseInput): Promise<Record<string, unknown>> {
  const first = await converse(ctx, opts);
  try {
    return asObject(parseJsonLoose(first));
  } catch {
    const repaired = await converse(ctx, {
      ...opts,
      user: `${opts.user}\n\nReturn ONLY a valid JSON object — no prose, no code fences.`,
      temperature: 0,
    });
    try {
      return asObject(parseJsonLoose(repaired));
    } catch {
      throw new Error(
        'AI by Workflows: the model did not return valid JSON. Try fewer fields or smaller input.',
      );
    }
  }
}

function asObject(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new Error('not an object');
  }
  return v as Record<string, unknown>;
}

// ─── Generate ────────────────────────────────────────────────────────────────

export const generate = defineUnit({
  key: 'ai_generate',
  displayName: 'AI: Generate',
  description: 'Write or transform text with AI (drafts, replies, rewrites, summaries).',
  category: 'ai',
  version: 1,
  inputs: z.object({
    instruction: z.string().min(1).meta({
      title: 'Prompt',
      description: 'What the AI should write. Insert data from previous steps with {{ }}.',
    }),
    system_prompt: z.string().optional().meta({
      title: 'System Prompt',
      description: 'Advanced: override the AI persona / rules.',
    }),
    temperature: z.number().min(0).max(1).default(0.7).meta({
      title: 'Creativity',
      description: '0 = focused/deterministic, 1 = creative.',
    }),
    max_tokens: z.number().int().min(1).max(8192).default(1024).meta({
      title: 'Max Output Tokens',
      description: 'Upper bound on response length (1–8192).',
    }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const text = await converse(ctx, {
      system: generateSystem(ctx.inputs.system_prompt),
      user: ctx.inputs.instruction,
      temperature: ctx.inputs.temperature,
      maxTokens: ctx.inputs.max_tokens,
      action: 'generate',
    });
    return { text };
  },
});

// ─── Extract ─────────────────────────────────────────────────────────────────

export const extract = defineUnit({
  key: 'ai_extract',
  displayName: 'AI: Extract Data',
  description:
    'Pull structured fields from text (e.g. lead, task, order). Each field becomes a variable.',
  category: 'ai',
  version: 1,
  inputs: z.object({
    input: z.string().min(1).meta({
      title: 'Data to Analyze',
      description: 'The text/content to extract from. Use {{ }} for data from previous steps.',
    }),
    fields: z
      .array(
        z.object({
          name: z.string().min(1).meta({ title: 'Field Name' }),
          type: z.enum(['string', 'number', 'boolean']).default('string').meta({ title: 'Type' }),
          description: z.string().optional().meta({ title: 'Description' }),
        }),
      )
      .min(1)
      .meta({
        title: 'Fields to Extract',
        description: 'Each field is returned as its own output variable (null if not found).',
      }),
    instructions: z.string().optional().meta({
      title: 'Extra Instructions',
      description: 'Advanced: extra guidance for the extraction.',
    }),
    temperature: z.number().min(0).max(1).default(0.1).meta({
      title: 'Creativity',
      description: 'Keep low for accurate extraction.',
    }),
    max_tokens: z
      .number()
      .int()
      .min(1)
      .max(8192)
      .default(1024)
      .meta({ title: 'Max Output Tokens' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const fields = ctx.inputs.fields as ExtractField[];
    const obj = await converseJson(ctx, {
      system: extractSystem(fields, ctx.inputs.instructions),
      user: dataBlock(ctx.inputs.input),
      temperature: ctx.inputs.temperature,
      maxTokens: ctx.inputs.max_tokens,
      action: 'extract',
    });
    // Always emit every requested field (null when the model omitted it).
    const out: Record<string, unknown> = {};
    for (const f of fields) out[f.name] = f.name in obj ? obj[f.name] : null;
    return out;
  },
});

// ─── Classify ────────────────────────────────────────────────────────────────

export const classify = defineUnit({
  key: 'ai_classify',
  displayName: 'AI: Classify',
  description: 'Assign text to one (or more) of your categories — great for routing/branching.',
  category: 'ai',
  version: 1,
  inputs: z.object({
    input: z.string().min(1).meta({
      title: 'Data to Classify',
      description: 'The text/content to classify. Use {{ }} for data from previous steps.',
    }),
    categories: z
      .array(
        z.object({
          label: z.string().min(1).meta({ title: 'Category' }),
          description: z.string().optional().meta({ title: 'When to use it' }),
        }),
      )
      .min(2)
      .meta({ title: 'Categories', description: 'The possible categories to choose from.' }),
    multi: z.boolean().default(false).meta({
      title: 'Allow Multiple',
      description: 'Let the AI return more than one matching category.',
    }),
    temperature: z.number().min(0).max(1).default(0).meta({ title: 'Creativity' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const categories = ctx.inputs.categories as Category[];
    const obj = await converseJson(ctx, {
      system: classifySystem(categories, ctx.inputs.multi),
      user: dataBlock(ctx.inputs.input),
      temperature: ctx.inputs.temperature,
      maxTokens: 512,
      action: 'classify',
    });
    const confidence = typeof obj.confidence === 'number' ? obj.confidence : null;
    if (ctx.inputs.multi) {
      const list = Array.isArray(obj.categories) ? obj.categories.map(String) : [];
      return { categories: list, confidence };
    }
    return { category: typeof obj.category === 'string' ? obj.category : null, confidence };
  },
});

export const workflowsAiUnits = [generate, extract, classify] as const;
