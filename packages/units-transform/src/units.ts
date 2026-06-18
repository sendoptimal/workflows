import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

// ─── helpers ──────────────────────────────────────────────────────────────────

function walkPath(root: unknown, path: string): unknown {
  if (path === '') return root;
  let current: unknown = root;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function renderValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

// ═══════════════════════════════════════════════════════════════════════════════
// TEXT
// ═══════════════════════════════════════════════════════════════════════════════

export const textUppercase = defineUnit({
  key: 'text_uppercase',
  displayName: 'Uppercase Text',
  description: 'Convert text to UPPERCASE.',
  category: 'utility',
  version: 1,
  inputs: z.object({ text: z.string().meta({ title: 'Text' }) }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => ({ result: (ctx.inputs as { text: string }).text.toUpperCase() }),
});

export const textLowercase = defineUnit({
  key: 'text_lowercase',
  displayName: 'Lowercase Text',
  description: 'Convert text to lowercase.',
  category: 'utility',
  version: 1,
  inputs: z.object({ text: z.string().meta({ title: 'Text' }) }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => ({ result: (ctx.inputs as { text: string }).text.toLowerCase() }),
});

export const textTrim = defineUnit({
  key: 'text_trim',
  displayName: 'Trim Whitespace',
  description: 'Remove leading and trailing whitespace from text.',
  category: 'utility',
  version: 1,
  inputs: z.object({ text: z.string().meta({ title: 'Text' }) }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => ({ result: (ctx.inputs as { text: string }).text.trim() }),
});

export const textLength = defineUnit({
  key: 'text_length',
  displayName: 'Text Length',
  description: 'Return the number of characters in a text string.',
  category: 'utility',
  version: 1,
  inputs: z.object({ text: z.string().meta({ title: 'Text' }) }),
  outputs: z.object({ length: z.number().int() }),
  run: async (ctx) => ({ length: (ctx.inputs as { text: string }).text.length }),
});

export const textReplace = defineUnit({
  key: 'text_replace',
  displayName: 'Find & Replace Text',
  description: 'Replace all occurrences of a substring. Supports plain text or regex.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    text: z.string().meta({ title: 'Text' }),
    find: z.string().meta({ title: 'Find', description: 'Text to search for' }),
    replace: z
      .string()
      .meta({ title: 'Replace with', description: 'Replacement text (leave blank to delete)' }),
    useRegex: z
      .boolean()
      .default(false)
      .meta({ title: 'Use Regex', description: 'Treat Find as a regular expression' }),
  }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => {
    const { text, find, replace, useRegex } = ctx.inputs as {
      text: string;
      find: string;
      replace: string;
      useRegex: boolean;
    };
    const result = useRegex
      ? text.replace(new RegExp(find, 'g'), replace)
      : text.replaceAll(find, replace);
    return { result };
  },
});

export const textSplit = defineUnit({
  key: 'text_split',
  displayName: 'Split Text',
  description: 'Split text by a delimiter into an array of parts.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    text: z.string().meta({ title: 'Text' }),
    delimiter: z
      .string()
      .default(',')
      .meta({ title: 'Delimiter', description: 'Character to split on, e.g. , or \\n' }),
  }),
  outputs: z.object({ parts: z.array(z.string()), count: z.number().int() }),
  run: async (ctx) => {
    const { text, delimiter } = ctx.inputs as { text: string; delimiter: string };
    const parts = text
      .split(delimiter === '\\n' ? '\n' : delimiter)
      .map((s) => s.trim())
      .filter(Boolean);
    return { parts, count: parts.length };
  },
});

export const textJoin = defineUnit({
  key: 'text_join',
  displayName: 'Join Text',
  description: 'Join an array of values into a single string with a separator.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    values: z.array(z.unknown()).meta({ title: 'Values', description: 'Array of values to join' }),
    separator: z.string().default(', ').meta({ title: 'Separator' }),
  }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => {
    const { values, separator } = ctx.inputs as { values: unknown[]; separator: string };
    return { result: values.map(renderValue).join(separator) };
  },
});

export const textExtract = defineUnit({
  key: 'text_extract',
  displayName: 'Extract with Regex',
  description: 'Extract the first match (or a specific group) using a regular expression.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    text: z.string().meta({ title: 'Text' }),
    pattern: z
      .string()
      .meta({ title: 'Pattern', description: 'Regular expression, e.g. \\d+ or ([a-z]+)@' }),
    group: z
      .number()
      .int()
      .min(0)
      .default(0)
      .meta({ title: 'Capture Group', description: '0 = full match, 1 = first group, etc.' }),
  }),
  outputs: z.object({ match: z.string().nullable(), found: z.boolean() }),
  run: async (ctx) => {
    const { text, pattern, group } = ctx.inputs as { text: string; pattern: string; group: number };
    const m = text.match(new RegExp(pattern));
    const match = m ? (m[group] ?? null) : null;
    return { match, found: match !== null };
  },
});

export const textCapitalize = defineUnit({
  key: 'text_capitalize',
  displayName: 'Capitalize Text',
  description: 'Capitalize the first letter of each word (Title Case).',
  category: 'utility',
  version: 1,
  inputs: z.object({ text: z.string().meta({ title: 'Text' }) }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => ({
    result: (ctx.inputs as { text: string }).text
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase()),
  }),
});

export const emailDomain = defineUnit({
  key: 'email_domain',
  displayName: 'Extract Email Domain',
  description: 'Extract the domain part from an email address (e.g. john@gmail.com → gmail.com).',
  category: 'utility',
  version: 1,
  inputs: z.object({
    email: z.string().email().meta({ title: 'Email Address' }),
  }),
  outputs: z.object({
    domain: z.string().describe('The domain, e.g. gmail.com'),
    isFreeDomain: z
      .boolean()
      .describe('True for common free providers (gmail, yahoo, hotmail, outlook, etc.)'),
    provider: z.string().describe('Normalized provider name, e.g. "gmail"'),
  }),
  run: async (ctx) => {
    const { email } = ctx.inputs as { email: string };
    const domain = email.split('@')[1]?.toLowerCase() ?? '';
    const FREE_DOMAINS = new Set([
      'gmail.com',
      'yahoo.com',
      'hotmail.com',
      'outlook.com',
      'protonmail.com',
      'icloud.com',
      'aol.com',
      'live.com',
      'msn.com',
      'ymail.com',
      'yahoo.co.uk',
      'yahoo.in',
      'googlemail.com',
      'me.com',
    ]);
    const isFreeDomain = FREE_DOMAINS.has(domain);
    const provider = domain.split('.')[0] ?? domain;
    return { domain, isFreeDomain, provider };
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// NUMBER
// ═══════════════════════════════════════════════════════════════════════════════

export const numberAdd = defineUnit({
  key: 'number_add',
  displayName: 'Add Numbers',
  description: 'Add two numbers together.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    a: z.number().meta({ title: 'First number' }),
    b: z.number().meta({ title: 'Second number' }),
  }),
  outputs: z.object({ result: z.number() }),
  run: async (ctx) => {
    const { a, b } = ctx.inputs as { a: number; b: number };
    return { result: a + b };
  },
});

export const numberFormat = defineUnit({
  key: 'number_format',
  displayName: 'Format Number',
  description: 'Format a number with decimal places, thousands separators, or as currency.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    number: z.number().meta({ title: 'Number' }),
    decimals: z.number().int().min(0).max(10).default(2).meta({ title: 'Decimal Places' }),
    style: z
      .enum(['decimal', 'currency', 'percent'])
      .default('decimal')
      .meta({ title: 'Format Style' }),
    currency: z
      .string()
      .default('USD')
      .meta({ title: 'Currency Code', description: 'ISO code e.g. USD, EUR, INR' }),
    locale: z
      .string()
      .default('en-US')
      .meta({ title: 'Locale', description: 'e.g. en-US, de-DE, en-IN' }),
  }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => {
    const {
      number: n,
      decimals,
      style,
      currency,
      locale,
    } = ctx.inputs as {
      number: number;
      decimals: number;
      style: 'decimal' | 'currency' | 'percent';
      currency: string;
      locale: string;
    };
    const result = new Intl.NumberFormat(locale, {
      style,
      currency: style === 'currency' ? currency : undefined,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(n);
    return { result };
  },
});

export const numberRound = defineUnit({
  key: 'number_round',
  displayName: 'Round Number',
  description: 'Round a number to a specified number of decimal places.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    number: z.number().meta({ title: 'Number' }),
    decimals: z.number().int().min(0).max(10).default(0).meta({ title: 'Decimal Places' }),
    direction: z.enum(['nearest', 'up', 'down']).default('nearest').meta({ title: 'Direction' }),
  }),
  outputs: z.object({ result: z.number() }),
  run: async (ctx) => {
    const {
      number: n,
      decimals,
      direction,
    } = ctx.inputs as {
      number: number;
      decimals: number;
      direction: 'nearest' | 'up' | 'down';
    };
    const factor = Math.pow(10, decimals);
    let result: number;
    if (direction === 'up') result = Math.ceil(n * factor) / factor;
    else if (direction === 'down') result = Math.floor(n * factor) / factor;
    else result = Math.round(n * factor) / factor;
    return { result };
  },
});

// ─── number helpers ─────────────────────────────────────────────────────────────

/** Coerce one operand to a finite number; throws a clear error otherwise. */
function toFiniteNumber(v: unknown, label: string): number {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`number_math: ${label} is not a finite number`);
    return v;
  }
  if (typeof v === 'string') {
    const t = v.trim().replace(/,/g, '');
    if (t === '') throw new Error(`number_math: ${label} is empty`);
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error(`number_math: cannot parse "${v}" as a number`);
    return n;
  }
  throw new Error(`number_math: ${label} must be a number`);
}

/** Gather operands from the `values` array plus optional a/b convenience fields. */
function gatherOperands(values: unknown[] | undefined, a: unknown, b: unknown): number[] {
  const out: number[] = [];
  if (a !== undefined && a !== null && a !== '') out.push(toFiniteNumber(a, 'a'));
  if (b !== undefined && b !== null && b !== '') out.push(toFiniteNumber(b, 'b'));
  if (Array.isArray(values)) {
    values.forEach((v, idx) => {
      if (v === undefined || v === null || v === '') return; // skip blanks
      out.push(toFiniteNumber(v, `values[${String(idx)}]`));
    });
  }
  return out;
}

export const numberMath = defineUnit({
  key: 'number_math',
  displayName: 'Perform Math Operation',
  description:
    'Add, subtract, multiply, divide, or aggregate (sum/average/min/max) a list of numbers. Combine values from the list and the a/b fields; left-to-right for non-commutative ops.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    operation: z
      .enum([
        'add',
        'subtract',
        'multiply',
        'divide',
        'modulo',
        'power',
        'sum',
        'average',
        'min',
        'max',
      ])
      .default('add')
      .meta({
        title: 'Operation',
        'x-ncb-enum-options': [
          { value: 'add', label: 'Add (+)', description: 'Adds all the numbers together.' },
          {
            value: 'subtract',
            label: 'Subtract (−)',
            description: 'Subtracts each number from the first, left to right (10, 3 → 7).',
          },
          {
            value: 'multiply',
            label: 'Multiply (×)',
            description: 'Multiplies all the numbers together.',
          },
          {
            value: 'divide',
            label: 'Divide (÷)',
            description: 'Divides the first number by the rest, left to right (20, 4 → 5).',
          },
          {
            value: 'modulo',
            label: 'Remainder (mod)',
            description:
              'The remainder left after dividing the first number by the second (10, 3 → 1).',
          },
          {
            value: 'power',
            label: 'Power (xʸ)',
            description: 'Raises the first number to the power of the next (2, 3 → 8).',
          },
          {
            value: 'sum',
            label: 'Sum',
            description: 'Adds every number in the list — same as Add, named for clarity.',
          },
          {
            value: 'average',
            label: 'Average',
            description: 'The mean: adds the numbers and divides by how many there are.',
          },
          { value: 'min', label: 'Minimum', description: 'The smallest number in the list.' },
          { value: 'max', label: 'Maximum', description: 'The largest number in the list.' },
        ],
      }),
    values: z.array(z.unknown()).default([]).meta({
      title: 'Values',
      description:
        'The numbers to operate on — one per row (commas inside a row are also split). Leave empty if you only use the two fields below.',
    }),
    a: z
      .unknown()
      .optional()
      .meta({
        title: 'First number',
        description: 'Optional. A single number placed before the list (e.g. 10 in 10 − 3).',
      }),
    b: z
      .unknown()
      .optional()
      .meta({
        title: 'Second number',
        description: 'Optional. A single number placed after the list (e.g. 3 in 10 − 3).',
      }),
  }),
  outputs: z.object({ result: z.number() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { operation, values, a, b } = ctx.inputs as {
      operation: string;
      values?: unknown[];
      a?: unknown;
      b?: unknown;
    };
    const nums = gatherOperands(values, a, b);
    if (nums.length === 0) throw new Error('number_math: no numeric operands provided');

    let result: number;
    switch (operation) {
      case 'add':
      case 'sum':
        result = nums.reduce((x, y) => x + y, 0);
        break;
      case 'multiply':
        result = nums.reduce((x, y) => x * y, 1);
        break;
      case 'average':
        result = nums.reduce((x, y) => x + y, 0) / nums.length;
        break;
      case 'min':
        result = Math.min(...nums);
        break;
      case 'max':
        result = Math.max(...nums);
        break;
      case 'subtract':
        result = nums.reduce((x, y) => x - y);
        break;
      case 'divide':
        result = nums.reduce((x, y) => {
          if (y === 0) throw new Error('number_math: division by zero');
          return x / y;
        });
        break;
      case 'modulo':
        result = nums.reduce((x, y) => {
          if (y === 0) throw new Error('number_math: modulo by zero');
          return x % y;
        });
        break;
      case 'power':
        result = nums.reduce((x, y) => Math.pow(x, y));
        break;
      default:
        throw new Error(`number_math: unknown operation "${operation}"`);
    }
    if (!Number.isFinite(result)) throw new Error('number_math: result is not a finite number');
    return { result };
  },
});

export const numberRandom = defineUnit({
  key: 'number_random',
  displayName: 'Random Number',
  description: 'Generate a random number between a lower and upper bound (inclusive).',
  category: 'utility',
  version: 1,
  inputs: z.object({
    min: z.number().default(0).meta({ title: 'Lower bound' }),
    max: z.number().default(100).meta({ title: 'Upper bound' }),
    decimals: z.number().int().min(0).max(10).default(0).meta({ title: 'Decimal Places' }),
  }),
  outputs: z.object({ result: z.number() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { min, max, decimals } = ctx.inputs;
    // Tolerate swapped bounds rather than erroring.
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    const raw = lo + Math.random() * (hi - lo);
    const factor = Math.pow(10, decimals);
    return { result: Math.round(raw * factor) / factor };
  },
});

export const numberFormula = defineUnit({
  key: 'number_formula',
  displayName: 'Spreadsheet-Style Formula',
  description:
    'Evaluate an arithmetic formula with + - * / % ^, parentheses, and named variables (e.g. "(a + b) * 2"). No code execution — only math.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    formula: z
      .string()
      .meta({ title: 'Formula', description: 'e.g. (price * qty) * (1 - discount)' }),
    variables: z.record(z.string(), z.unknown()).default({}).meta({
      title: 'Variables',
      description: 'Named values referenced by the formula',
    }),
  }),
  outputs: z.object({ result: z.number() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { formula, variables } = ctx.inputs;
    return { result: evalFormula(formula, variables) };
  },
});

// ─── safe arithmetic evaluator (shunting-yard, no eval) ───────────────────────────

type Tok =
  | { t: 'num'; v: number }
  | { t: 'id'; v: string }
  | { t: 'op'; v: string }
  | { t: 'lp' }
  | { t: 'rp' };

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      const n = Number(src.slice(i, j));
      if (!Number.isFinite(n))
        throw new Error(`number_formula: invalid number "${src.slice(i, j)}"`);
      toks.push({ t: 'num', v: n });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j++;
      toks.push({ t: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if ('+-*/%^'.includes(c)) {
      toks.push({ t: 'op', v: c });
      i++;
      continue;
    }
    if (c === '(') {
      toks.push({ t: 'lp' });
      i++;
      continue;
    }
    if (c === ')') {
      toks.push({ t: 'rp' });
      i++;
      continue;
    }
    throw new Error(`number_formula: unexpected character "${c}"`);
  }
  return toks;
}

const PREC: Record<string, number> = { 'u-': 5, '^': 4, '*': 3, '/': 3, '%': 3, '+': 2, '-': 2 };
const RIGHT_ASSOC = new Set(['^', 'u-']);

function evalFormula(formula: string, variables: Record<string, unknown>): number {
  if (formula.trim() === '') throw new Error('number_formula: formula is empty');
  const toks = tokenize(formula);
  const output: Tok[] = [];
  const ops: Tok[] = [];
  let prev: Tok | undefined;

  for (const tok of toks) {
    if (tok.t === 'num' || tok.t === 'id') {
      output.push(tok);
    } else if (tok.t === 'op') {
      // A '-' or '+' is unary when it starts an expression or follows an op/'('.
      const isUnary =
        (tok.v === '-' || tok.v === '+') &&
        (prev === undefined || prev.t === 'op' || prev.t === 'lp');
      const o = isUnary ? { t: 'op' as const, v: tok.v === '-' ? 'u-' : 'u+' } : tok;
      if (o.v !== 'u+') {
        while (ops.length > 0) {
          const top = ops[ops.length - 1]!;
          if (top.t !== 'op') break;
          const higher = RIGHT_ASSOC.has(o.v)
            ? PREC[top.v]! > PREC[o.v]!
            : PREC[top.v]! >= PREC[o.v]!;
          if (!higher) break;
          output.push(ops.pop()!);
        }
        ops.push(o);
      }
    } else if (tok.t === 'lp') {
      ops.push(tok);
    } else {
      let matched = false;
      while (ops.length > 0) {
        const top = ops.pop()!;
        if (top.t === 'lp') {
          matched = true;
          break;
        }
        output.push(top);
      }
      if (!matched) throw new Error('number_formula: mismatched parentheses');
    }
    prev = tok;
  }
  while (ops.length > 0) {
    const top = ops.pop()!;
    if (top.t === 'lp' || top.t === 'rp') throw new Error('number_formula: mismatched parentheses');
    output.push(top);
  }

  const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };
  const st: number[] = [];
  for (const tok of output) {
    if (tok.t === 'num') {
      st.push(tok.v);
    } else if (tok.t === 'id') {
      const key = tok.v;
      const raw = Object.prototype.hasOwnProperty.call(variables, key)
        ? variables[key]
        : CONSTS[key.toLowerCase()];
      if (raw === undefined) throw new Error(`number_formula: unknown variable "${key}"`);
      st.push(toFiniteNumber(raw, `variable "${key}"`));
    } else if (tok.t === 'op') {
      if (tok.v === 'u-') {
        const x = st.pop();
        if (x === undefined) throw new Error('number_formula: malformed expression');
        st.push(-x);
        continue;
      }
      const y = st.pop();
      const x = st.pop();
      if (x === undefined || y === undefined)
        throw new Error('number_formula: malformed expression');
      switch (tok.v) {
        case '+':
          st.push(x + y);
          break;
        case '-':
          st.push(x - y);
          break;
        case '*':
          st.push(x * y);
          break;
        case '/':
          if (y === 0) throw new Error('number_formula: division by zero');
          st.push(x / y);
          break;
        case '%':
          if (y === 0) throw new Error('number_formula: modulo by zero');
          st.push(x % y);
          break;
        case '^':
          st.push(Math.pow(x, y));
          break;
        default:
          throw new Error(`number_formula: unknown operator "${tok.v}"`);
      }
    }
  }
  if (st.length !== 1) throw new Error('number_formula: malformed expression');
  const result = st[0]!;
  if (!Number.isFinite(result)) throw new Error('number_formula: result is not a finite number');
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════════
// TEMPLATE / JSON
// ═══════════════════════════════════════════════════════════════════════════════

export const template = defineUnit({
  key: 'template',
  displayName: 'Render Template',
  description: 'Fill a text template with values from previous steps.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    template: z
      .string()
      .meta({
        title: 'Template',
        description: 'Use {{fieldName}} placeholders, e.g. Hello {{name}}!',
      }),
    values: z.record(z.string(), z.unknown()).default({}).meta({ title: 'Values' }),
  }),
  outputs: z.object({ rendered: z.string() }),
  run: async (ctx) => {
    const { template: tpl, values } = ctx.inputs as {
      template: string;
      values: Record<string, unknown>;
    };
    const rendered = tpl.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, expr: string) =>
      renderValue(walkPath(values, expr.trim())),
    );
    return { rendered };
  },
});

export const json = defineUnit({
  key: 'json',
  displayName: 'JSON to Text',
  description: 'Convert a value to a JSON string.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    input: z.unknown().meta({ title: 'Value' }),
    pretty: z
      .boolean()
      .default(false)
      .meta({ title: 'Pretty print', description: 'Add indentation for readability' }),
  }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => {
    const { input, pretty } = ctx.inputs as { input: unknown; pretty: boolean };
    return { result: pretty ? JSON.stringify(input, null, 2) : JSON.stringify(input) };
  },
});

export const dateParse = defineUnit({
  key: 'date_parse',
  displayName: 'Format Date',
  description: 'Parse and reformat a date string.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    date: z.string().meta({ title: 'Date', description: 'ISO 8601 or any parseable date string' }),
    outputFormat: z
      .enum(['iso', 'date', 'time', 'datetime_local', 'relative', 'timestamp'])
      .default('date')
      .meta({ title: 'Output Format' }),
    locale: z.string().default('en-US').meta({ title: 'Locale' }),
  }),
  outputs: z.object({ result: z.string(), timestamp: z.number() }),
  run: async (ctx) => {
    const { date, outputFormat, locale } = ctx.inputs as {
      date: string;
      outputFormat: string;
      locale: string;
    };
    const d = new Date(date);
    if (isNaN(d.getTime())) throw new Error(`Invalid date: ${date}`);
    let result: string;
    switch (outputFormat) {
      case 'iso':
        result = d.toISOString();
        break;
      case 'date':
        result = d.toLocaleDateString(locale);
        break;
      case 'time':
        result = d.toLocaleTimeString(locale);
        break;
      case 'datetime_local':
        result = d.toLocaleString(locale);
        break;
      case 'timestamp':
        result = String(Math.floor(d.getTime() / 1000));
        break;
      case 'relative': {
        const diff = Date.now() - d.getTime();
        const abs = Math.abs(diff);
        if (abs < 60000) result = 'just now';
        else if (abs < 3600000) result = `${String(Math.round(abs / 60000))} min ago`;
        else if (abs < 86400000) result = `${String(Math.round(abs / 3600000))} hours ago`;
        else result = `${String(Math.round(abs / 86400000))} days ago`;
        break;
      }
      default:
        result = d.toLocaleDateString(locale);
    }
    return { result, timestamp: Math.floor(d.getTime() / 1000) };
  },
});

// ─── date helpers ─────────────────────────────────────────────────────────────

/** Parse a date string/number into a Date, throwing a clear error when invalid. */
function parseDate(value: unknown, label: string): Date {
  // Accept epoch seconds or millis as numbers.
  if (typeof value === 'number') {
    const ms = value < 1e12 ? value * 1000 : value; // heuristic: seconds vs millis
    const d = new Date(ms);
    if (isNaN(d.getTime())) throw new Error(`${label}: invalid date ${String(value)}`);
    return d;
  }
  if (typeof value !== 'string') throw new Error(`${label}: date must be a string or number`);
  const s = value.trim();
  if (s === '') throw new Error(`${label}: date is empty`);
  const d = new Date(s);
  if (isNaN(d.getTime())) throw new Error(`${label}: invalid date "${s}"`);
  return d;
}

const MS_PER: Record<string, number> = {
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
  weeks: 604_800_000,
};

export const dateAdd = defineUnit({
  key: 'date_add',
  displayName: 'Add / Subtract Time',
  description: 'Shift a date forward or backward by an amount of time (seconds … years).',
  category: 'utility',
  version: 1,
  inputs: z.object({
    date: z.string().meta({ title: 'Date', description: 'ISO 8601 or any parseable date string' }),
    amount: z.number().default(0).meta({ title: 'Amount' }),
    unit: z
      .enum(['seconds', 'minutes', 'hours', 'days', 'weeks', 'months', 'years'])
      .default('days')
      .meta({ title: 'Unit' }),
    direction: z.enum(['add', 'subtract']).default('add').meta({ title: 'Direction' }),
  }),
  outputs: z.object({ result: z.string(), timestamp: z.number() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { date, amount, unit, direction } = ctx.inputs as {
      date: string;
      amount: number;
      unit: string;
      direction: 'add' | 'subtract';
    };
    const d = parseDate(date, 'date_add');
    const signed = direction === 'subtract' ? -amount : amount;
    if (unit === 'months') {
      // Calendar-aware: clamp to the last valid day so Jan 31 + 1 month → Feb 28/29.
      const day = d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + signed);
      const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(day, lastDay));
    } else if (unit === 'years') {
      d.setUTCFullYear(d.getUTCFullYear() + signed);
    } else {
      const ms = MS_PER[unit];
      if (ms === undefined) throw new Error(`date_add: unknown unit "${unit}"`);
      d.setTime(d.getTime() + signed * ms);
    }
    return { result: d.toISOString(), timestamp: Math.floor(d.getTime() / 1000) };
  },
});

export const dateCompare = defineUnit({
  key: 'date_compare',
  displayName: 'Compare Dates',
  description: 'Compare two dates: which is earlier, and the difference between them.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    date1: z.string().meta({ title: 'First date' }),
    date2: z.string().meta({ title: 'Second date' }),
  }),
  outputs: z.object({
    comparison: z.enum(['before', 'after', 'equal']).describe('date1 relative to date2'),
    diffMs: z.number().describe('date1 - date2 in milliseconds (signed)'),
    diffSeconds: z.number(),
    diffMinutes: z.number(),
    diffHours: z.number(),
    diffDays: z.number(),
    absDays: z.number().describe('Absolute whole-day difference'),
  }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { date1, date2 } = ctx.inputs;
    const a = parseDate(date1, 'date_compare (date1)');
    const b = parseDate(date2, 'date_compare (date2)');
    const diffMs = a.getTime() - b.getTime();
    const comparison: 'before' | 'after' | 'equal' =
      diffMs === 0 ? 'equal' : diffMs < 0 ? 'before' : 'after';
    return {
      comparison,
      diffMs,
      diffSeconds: diffMs / 1000,
      diffMinutes: diffMs / 60_000,
      diffHours: diffMs / 3_600_000,
      diffDays: diffMs / 86_400_000,
      absDays: Math.floor(Math.abs(diffMs) / 86_400_000),
    };
  },
});

// Keep old units for backward compat but don't export them under new names
export const text = defineUnit({
  key: 'text',
  displayName: 'Text Ops (legacy)',
  description: 'Use the individual text units instead.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    input: z.string(),
    op: z.enum(['upper', 'lower', 'trim', 'length', 'reverse', 'split', 'replace']),
    arg1: z.string().optional(),
    arg2: z.string().optional(),
  }),
  outputs: z.object({ result: z.union([z.string(), z.number(), z.array(z.string())]) }),
  run: async (ctx) => {
    const { input, op, arg1, arg2 } = ctx.inputs as {
      input: string;
      op: string;
      arg1?: string;
      arg2?: string;
    };
    switch (op) {
      case 'upper':
        return { result: input.toUpperCase() };
      case 'lower':
        return { result: input.toLowerCase() };
      case 'trim':
        return { result: input.trim() };
      case 'length':
        return { result: input.length };
      case 'reverse':
        return { result: [...input].reverse().join('') };
      case 'split':
        return { result: input.split(arg1 ?? ',') };
      case 'replace':
        return { result: input.replaceAll(arg1 ?? '', arg2 ?? '') };
      default:
        return { result: input };
    }
  },
});

export const number = defineUnit({
  key: 'number',
  displayName: 'Number Ops (legacy)',
  description: 'Use the individual number units instead.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    a: z.number(),
    op: z.enum(['add', 'sub', 'mul', 'div', 'round', 'floor', 'ceil', 'abs']),
    b: z.number().optional(),
  }),
  outputs: z.object({ result: z.number() }),
  run: async (ctx) => {
    const { a, op, b } = ctx.inputs as { a: number; op: string; b?: number };
    // Unary ops never need `b`.
    switch (op) {
      case 'round':
        return { result: Math.round(a) };
      case 'floor':
        return { result: Math.floor(a) };
      case 'ceil':
        return { result: Math.ceil(a) };
      case 'abs':
        return { result: Math.abs(a) };
    }
    // Binary ops require a second operand — fail loudly rather than guess a default.
    if (b === undefined || b === null) {
      throw new Error(`number: operation "${op}" requires b`);
    }
    switch (op) {
      case 'add':
        return { result: a + b };
      case 'sub':
        return { result: a - b };
      case 'mul':
        return { result: a * b };
      case 'div':
        if (b === 0) throw new Error('number: division by zero');
        return { result: a / b };
      default:
        return { result: a };
    }
  },
});
