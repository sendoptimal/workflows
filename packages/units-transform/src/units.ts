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
    replace: z.string().meta({ title: 'Replace with', description: 'Replacement text (leave blank to delete)' }),
    useRegex: z.boolean().default(false).meta({ title: 'Use Regex', description: 'Treat Find as a regular expression' }),
  }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => {
    const { text, find, replace, useRegex } = ctx.inputs as {
      text: string; find: string; replace: string; useRegex: boolean;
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
    delimiter: z.string().default(',').meta({ title: 'Delimiter', description: 'Character to split on, e.g. , or \\n' }),
  }),
  outputs: z.object({ parts: z.array(z.string()), count: z.number().int() }),
  run: async (ctx) => {
    const { text, delimiter } = ctx.inputs as { text: string; delimiter: string };
    const parts = text.split(delimiter === '\\n' ? '\n' : delimiter).map((s) => s.trim()).filter(Boolean);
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
    pattern: z.string().meta({ title: 'Pattern', description: 'Regular expression, e.g. \\d+ or ([a-z]+)@' }),
    group: z.number().int().min(0).default(0).meta({ title: 'Capture Group', description: '0 = full match, 1 = first group, etc.' }),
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
    isFreeDomain: z.boolean().describe('True for common free providers (gmail, yahoo, hotmail, outlook, etc.)'),
    provider: z.string().describe('Normalized provider name, e.g. "gmail"'),
  }),
  run: async (ctx) => {
    const { email } = ctx.inputs as { email: string };
    const domain = email.split('@')[1]?.toLowerCase() ?? '';
    const FREE_DOMAINS = new Set([
      'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'protonmail.com',
      'icloud.com', 'aol.com', 'live.com', 'msn.com', 'ymail.com',
      'yahoo.co.uk', 'yahoo.in', 'googlemail.com', 'me.com',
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
  run: async (ctx) => { const { a, b } = ctx.inputs as { a: number; b: number }; return { result: a + b }; },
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
    style: z.enum(['decimal', 'currency', 'percent']).default('decimal').meta({ title: 'Format Style' }),
    currency: z.string().default('USD').meta({ title: 'Currency Code', description: 'ISO code e.g. USD, EUR, INR' }),
    locale: z.string().default('en-US').meta({ title: 'Locale', description: 'e.g. en-US, de-DE, en-IN' }),
  }),
  outputs: z.object({ result: z.string() }),
  run: async (ctx) => {
    const { number: n, decimals, style, currency, locale } = ctx.inputs as {
      number: number; decimals: number; style: 'decimal' | 'currency' | 'percent'; currency: string; locale: string;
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
    const { number: n, decimals, direction } = ctx.inputs as {
      number: number; decimals: number; direction: 'nearest' | 'up' | 'down';
    };
    const factor = Math.pow(10, decimals);
    let result: number;
    if (direction === 'up') result = Math.ceil(n * factor) / factor;
    else if (direction === 'down') result = Math.floor(n * factor) / factor;
    else result = Math.round(n * factor) / factor;
    return { result };
  },
});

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
    template: z.string().meta({ title: 'Template', description: 'Use {{fieldName}} placeholders, e.g. Hello {{name}}!' }),
    values: z.record(z.string(), z.unknown()).default({}).meta({ title: 'Values' }),
  }),
  outputs: z.object({ rendered: z.string() }),
  run: async (ctx) => {
    const { template: tpl, values } = ctx.inputs as { template: string; values: Record<string, unknown> };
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
    pretty: z.boolean().default(false).meta({ title: 'Pretty print', description: 'Add indentation for readability' }),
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
    outputFormat: z.enum(['iso', 'date', 'time', 'datetime_local', 'relative', 'timestamp']).default('date')
      .meta({ title: 'Output Format' }),
    locale: z.string().default('en-US').meta({ title: 'Locale' }),
  }),
  outputs: z.object({ result: z.string(), timestamp: z.number() }),
  run: async (ctx) => {
    const { date, outputFormat, locale } = ctx.inputs as {
      date: string; outputFormat: string; locale: string;
    };
    const d = new Date(date);
    if (isNaN(d.getTime())) throw new Error(`Invalid date: ${date}`);
    let result: string;
    switch (outputFormat) {
      case 'iso': result = d.toISOString(); break;
      case 'date': result = d.toLocaleDateString(locale); break;
      case 'time': result = d.toLocaleTimeString(locale); break;
      case 'datetime_local': result = d.toLocaleString(locale); break;
      case 'timestamp': result = String(Math.floor(d.getTime() / 1000)); break;
      case 'relative': {
        const diff = Date.now() - d.getTime();
        const abs = Math.abs(diff);
        if (abs < 60000) result = 'just now';
        else if (abs < 3600000) result = `${String(Math.round(abs / 60000))} min ago`;
        else if (abs < 86400000) result = `${String(Math.round(abs / 3600000))} hours ago`;
        else result = `${String(Math.round(abs / 86400000))} days ago`;
        break;
      }
      default: result = d.toLocaleDateString(locale);
    }
    return { result, timestamp: Math.floor(d.getTime() / 1000) };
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
    const { input, op, arg1, arg2 } = ctx.inputs as { input: string; op: string; arg1?: string; arg2?: string };
    switch (op) {
      case 'upper': return { result: input.toUpperCase() };
      case 'lower': return { result: input.toLowerCase() };
      case 'trim': return { result: input.trim() };
      case 'length': return { result: input.length };
      case 'reverse': return { result: [...input].reverse().join('') };
      case 'split': return { result: input.split(arg1 ?? ',') };
      case 'replace': return { result: input.replaceAll(arg1 ?? '', arg2 ?? '') };
      default: return { result: input };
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
    switch (op) {
      case 'add': return { result: a + (b ?? 0) };
      case 'sub': return { result: a - (b ?? 0) };
      case 'mul': return { result: a * (b ?? 1) };
      case 'div': return { result: b ? a / b : 0 };
      case 'round': return { result: Math.round(a) };
      case 'floor': return { result: Math.floor(a) };
      case 'ceil': return { result: Math.ceil(a) };
      case 'abs': return { result: Math.abs(a) };
      default: return { result: a };
    }
  },
});
