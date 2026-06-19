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
    left: z.unknown().meta({
      title: 'Value to Check',
      description: 'The value the run looks at when deciding whether to continue.',
    }),
    op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists']).meta({
      title: 'Condition',
      description:
        'How to compare the value: equals, not equals, greater/less than, contains, or simply exists.',
    }),
    right: z.unknown().optional().meta({
      title: 'Compare Against',
      description: 'The value to compare with (not needed when the condition is "exists").',
    }),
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
  inputs: z.object({
    values: z.record(z.string(), z.unknown()).meta({
      title: 'Variables to Set',
      description: 'Name-and-value pairs you want to save for use in later steps of this run.',
    }),
  }),
  outputs: z.object({ values: z.record(z.string(), z.unknown()) }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => ({ values: ctx.inputs.values }),
});

export const delay = defineUnit({
  key: 'delay',
  displayName: 'Delay',
  category: 'control',
  version: 1,
  inputs: z.object({
    ms: z.number().int().nonnegative().max(60_000).meta({
      title: 'Wait Time (milliseconds)',
      description:
        'How long to pause before continuing, in milliseconds (1000 = 1 second). Up to 60,000 (1 minute).',
    }),
  }),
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
    value: z.unknown().meta({
      title: 'Value to Check',
      description:
        'The value to test. Use a template like {{steps.1.output.status}} to pull it from an earlier step.',
    }),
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
      .meta({
        title: 'Condition',
        description:
          'How to test the value: equals, does not equal, greater/less than, contains, is empty, or is not empty.',
      }),
    compareTo: z.unknown().optional().meta({
      title: 'Compare Against',
      description: 'The value to compare with (not needed for "is empty" or "is not empty").',
    }),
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
    value: z.unknown().meta({
      title: 'Value to Route On',
      description:
        'The value that is matched against each path below to decide where the run goes.',
    }),
    case_1_label: z.string().optional().meta({
      title: 'Path 1 Name',
      description: 'A friendly name for the first path (this name becomes the chosen route).',
    }),
    case_1_value: z.unknown().optional().meta({
      title: 'Path 1 Match Value',
      description: 'Take Path 1 when the value above equals this.',
    }),
    case_2_label: z.string().optional().meta({
      title: 'Path 2 Name',
      description: 'A friendly name for the second path.',
    }),
    case_2_value: z.unknown().optional().meta({
      title: 'Path 2 Match Value',
      description: 'Take Path 2 when the value above equals this.',
    }),
    case_3_label: z.string().optional().meta({
      title: 'Path 3 Name',
      description: 'A friendly name for the third path.',
    }),
    case_3_value: z.unknown().optional().meta({
      title: 'Path 3 Match Value',
      description: 'Take Path 3 when the value above equals this.',
    }),
    case_4_label: z.string().optional().meta({
      title: 'Path 4 Name',
      description: 'A friendly name for the fourth path.',
    }),
    case_4_value: z.unknown().optional().meta({
      title: 'Path 4 Match Value',
      description: 'Take Path 4 when the value above equals this.',
    }),
    case_5_label: z.string().optional().meta({
      title: 'Path 5 Name',
      description: 'A friendly name for the fifth path.',
    }),
    case_5_value: z.unknown().optional().meta({
      title: 'Path 5 Match Value',
      description: 'Take Path 5 when the value above equals this.',
    }),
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
