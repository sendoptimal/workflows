import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

// Zapier-style early-exit. The engine does not yet halt on `passed:false` —
// pair this with a downstream Branch until that primitive lands.
export const filter = defineUnit({
  key: 'filter',
  displayName: 'Only continue if…',
  category: 'control',
  version: 1,
  inputs: z.object({
    left: z.unknown(),
    op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists']),
    right: z.unknown().optional(),
  }),
  outputs: z.object({ passed: z.boolean() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { left, op, right } = ctx.inputs;
    switch (op) {
      case 'eq':
        return { passed: left === right };
      case 'neq':
        return { passed: left !== right };
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte': {
        if (typeof left !== 'number' || typeof right !== 'number') {
          throw new Error('filter: gt/gte/lt/lte require numeric operands');
        }
        if (op === 'gt') return { passed: left > right };
        if (op === 'gte') return { passed: left >= right };
        if (op === 'lt') return { passed: left < right };
        return { passed: left <= right };
      }
      case 'contains': {
        if (typeof left === 'string') {
          return { passed: typeof right === 'string' && left.includes(right) };
        }
        if (Array.isArray(left)) return { passed: left.includes(right) };
        return { passed: false };
      }
      case 'exists':
        return { passed: left !== null && left !== undefined };
    }
  },
});

/**
 * Passthrough — a no-op step. Its purpose is to carry a node-level `filter`
 * config (Zapier "Only continue if…") as a standalone Filter step: the engine
 * evaluates the filter before the node runs, and this unit does nothing when
 * the filter passes. Outputs the trigger/previous data unchanged for convenience.
 */
export const passthrough = defineUnit({
  key: 'passthrough',
  displayName: 'Filter / Continue',
  description:
    'A no-op step. Attach a filter so the run only continues when its conditions match; otherwise the run stops cleanly.',
  category: 'control',
  version: 1,
  inputs: z.object({}).passthrough(),
  outputs: z.object({}).passthrough(),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => (ctx.inputs ?? {}) as Record<string, unknown>,
});

export const setVars = defineUnit({
  key: 'set',
  displayName: 'Set variables',
  category: 'control',
  version: 1,
  inputs: z.object({ values: z.record(z.string(), z.unknown()) }),
  outputs: z.object({ values: z.record(z.string(), z.unknown()) }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => ({ values: ctx.inputs.values }),
});

export const delay = defineUnit({
  key: 'delay',
  displayName: 'Delay',
  category: 'control',
  version: 1,
  inputs: z.object({ ms: z.number().int().nonnegative().max(60_000) }),
  outputs: z.object({ delayedMs: z.number().int().nonnegative() }),
  run: async (ctx) => {
    const start = Date.now();
    const ms = ctx.inputs.ms;
    const signal = (ctx as { abortSignal?: AbortSignal }).abortSignal;
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('delay aborted'));
        return;
      }
      const t = globalThis.setTimeout(() => {
        resolve();
      }, ms);
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            globalThis.clearTimeout(t);
            reject(new Error('delay aborted'));
          },
          { once: true },
        );
      }
    });
    return { delayedMs: Date.now() - start };
  },
});

export const branch = defineUnit({
  key: 'branch',
  displayName: 'Branch',
  description:
    'Continue on "true" or "false" path based on a condition. Use expression templates (e.g. {{steps.1.output.status}}) for the value fields.',
  category: 'control',
  version: 1,
  inputs: z.object({
    value: z.unknown().describe('Left-hand value to evaluate'),
    operator: z
      .enum([
        'equals',
        'not_equals',
        'greater_than',
        'less_than',
        'contains',
        'is_empty',
        'is_not_empty',
      ])
      .describe('Comparison operator'),
    compareTo: z
      .unknown()
      .optional()
      .describe('Right-hand value (not needed for is_empty / is_not_empty)'),
  }),
  outputs: z.object({ result: z.enum(['true', 'false']).describe('Which path the branch took') }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { value, operator, compareTo } = ctx.inputs;
    let pass = false;
    switch (operator) {
      case 'equals':
        pass = value === compareTo;
        break;
      case 'not_equals':
        pass = value !== compareTo;
        break;
      case 'greater_than':
        pass = Number(value) > Number(compareTo);
        break;
      case 'less_than':
        pass = Number(value) < Number(compareTo);
        break;
      case 'contains':
        pass =
          typeof value === 'string' && typeof compareTo === 'string' && value.includes(compareTo);
        break;
      case 'is_empty':
        pass =
          value === null ||
          value === undefined ||
          value === '' ||
          (Array.isArray(value) && value.length === 0);
        break;
      case 'is_not_empty':
        pass =
          value !== null &&
          value !== undefined &&
          value !== '' &&
          !(Array.isArray(value) && value.length === 0);
        break;
    }
    return { result: pass ? ('true' as const) : ('false' as const) };
  },
});

/**
 * Router — multi-way switch that matches an input value against up to 5 named
 * cases and outputs which route was taken. Useful for fan-out routing without
 * chaining multiple Branch units.
 *
 * Each `case_N_value` is compared to `value` using strict equality after
 * coercing both sides to strings (so numeric and string keys both work).
 * The first matching case wins. If no case matches, `route` is `"default"`.
 */
export const router = defineUnit({
  key: 'router',
  displayName: 'Router',
  description:
    'Route to one of up to 5 named paths based on a value. First match wins; falls through to "default" if none match.',
  category: 'control',
  version: 1,
  inputs: z.object({
    value: z.unknown().describe('The value to match against each case'),
    case_1_label: z.string().optional().describe('Label for case 1 (used as route name)'),
    case_1_value: z.unknown().optional().describe('Value that triggers case 1'),
    case_2_label: z.string().optional().describe('Label for case 2'),
    case_2_value: z.unknown().optional(),
    case_3_label: z.string().optional().describe('Label for case 3'),
    case_3_value: z.unknown().optional(),
    case_4_label: z.string().optional().describe('Label for case 4'),
    case_4_value: z.unknown().optional(),
    case_5_label: z.string().optional().describe('Label for case 5'),
    case_5_value: z.unknown().optional(),
  }),
  outputs: z.object({
    route: z.string().describe('The label of the matched case, or "default" if none matched'),
    matched: z.boolean().describe('Whether a non-default case matched'),
    value: z.unknown().describe('The original input value, passed through for convenience'),
  }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { value } = ctx.inputs;
    const cases: { label: string; caseValue: unknown }[] = [];
    for (let i = 1; i <= 5; i++) {
      const label = (ctx.inputs as Record<string, unknown>)[`case_${i}_label`];
      const caseValue = (ctx.inputs as Record<string, unknown>)[`case_${i}_value`];
      // Schema types each label as an optional string; only collect real string
      // labels so a non-string never stringifies to "[object Object]".
      if (typeof label === 'string' && label !== '') {
        cases.push({ label, caseValue });
      }
    }
    for (const c of cases) {
      // Loose equality: coerce both to string so "1" matches 1
      if (String(value) === String(c.caseValue) || value === c.caseValue) {
        return { route: c.label, matched: true, value };
      }
    }
    return { route: 'default', matched: false, value };
  },
});
