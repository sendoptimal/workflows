import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

/**
 * One node for (almost) every string operation. The `operation` selector picks
 * what to do; only the relevant operand fields matter per operation. Output is
 * `result` (string | string[] | boolean | number depending on the operation).
 *
 * Regex operations accept either a bare pattern (`\d+`) or `/pattern/flags`
 * syntax; the separate `flags` field is merged in.
 */
const OPERATIONS = [
  'uppercase',
  'lowercase',
  'capitalize',
  'title_case',
  'trim',
  'trim_start',
  'trim_end',
  'length',
  'replace',
  'replace_all',
  'regex_replace',
  'split',
  'join',
  'substring',
  'slice',
  'contains',
  'starts_with',
  'ends_with',
  'index_of',
  'pad_start',
  'pad_end',
  'repeat',
  'reverse',
  'regex_test',
  'regex_match',
  'regex_match_all',
  'url_encode',
  'url_decode',
  'slugify',
  'default',
  // ── Zapier-parity extractors & conveniences ──
  'extract_email',
  'extract_number',
  'extract_url',
  'extract_phone',
  'truncate',
  'remove_html',
  'word_count',
  'line_count',
  'to_ascii',
  'pluralize',
] as const;

type Op = (typeof OPERATIONS)[number];

interface StringOpInputs {
  operation: Op;
  input?: string;
  find?: string;
  replacement?: string;
  pattern?: string;
  flags?: string;
  start?: number;
  end?: number;
  length?: number;
  padChar?: string;
  separator?: string;
  fallback?: string;
}

/** Build a RegExp from a bare pattern or `/pattern/flags`, merging the flags field. */
function toRegExp(pattern: string, extraFlags?: string): RegExp {
  const m = /^\/(.*)\/([a-z]*)$/.exec(pattern);
  const body = m ? m[1]! : pattern;
  const flags = `${m ? m[2]! : ''}${extraFlags ?? ''}`
    .split('')
    .filter((c, i, a) => a.indexOf(c) === i)
    .join('');
  return new RegExp(body, flags);
}

function titleCase(s: string): string {
  return s.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

function slugify(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Strip combining marks and drop any remaining non-ASCII so the result is 7-bit clean. */
function toAscii(s: string): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[^\x00-\x7f]/g, '')
  );
}

/** Naive English pluralizer — covers the common regular cases, leaves the rest alone. */
function pluralize(word: string): string {
  if (word === '') return word;
  if (/(s|x|z|ch|sh)$/i.test(word)) return `${word}es`;
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  if (/(f)$/i.test(word)) return `${word.slice(0, -1)}ves`;
  if (/fe$/i.test(word)) return `${word.slice(0, -2)}ves`;
  return `${word}s`;
}

// First-match extractors. Each returns the matched string, or '' when nothing matches.
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const URL_RE = /\bhttps?:\/\/[^\s<>"')]+/i;
// A number with optional sign, thousands separators and a decimal part.
const NUMBER_RE = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/;
// Permissive phone matcher: optional +, then 7+ digits with common separators.
const PHONE_RE = /\+?\d[\d\s().-]{6,}\d/;

function firstMatch(s: string, re: RegExp): string {
  const m = re.exec(s);
  return m ? m[0] : '';
}

function compute(i: StringOpInputs): unknown {
  const s = i.input ?? '';
  const sep = i.separator ?? ',';
  switch (i.operation) {
    case 'uppercase':
      return s.toUpperCase();
    case 'lowercase':
      return s.toLowerCase();
    case 'capitalize':
      return s.length ? s.charAt(0).toUpperCase() + s.slice(1) : s;
    case 'title_case':
      return titleCase(s);
    case 'trim':
      return s.trim();
    case 'trim_start':
      return s.replace(/^\s+/, '');
    case 'trim_end':
      return s.replace(/\s+$/, '');
    case 'length':
      return s.length;
    case 'replace':
      return i.find ? s.replace(i.find, i.replacement ?? '') : s;
    case 'replace_all':
      return i.find ? s.split(i.find).join(i.replacement ?? '') : s;
    case 'regex_replace':
      return i.pattern
        ? s.replace(toRegExp(i.pattern, `${i.flags ?? ''}g`), i.replacement ?? '')
        : s;
    case 'split':
      return s.split(i.find ?? sep);
    case 'join': {
      // Accept a JSON array string, else split the input by separator first.
      let arr: unknown[];
      try {
        const parsed: unknown = JSON.parse(s);
        arr = Array.isArray(parsed) ? parsed : s.split(sep);
      } catch {
        arr = s.split(sep);
      }
      return arr
        .map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
        .join(i.replacement ?? sep);
    }
    case 'substring':
      return s.substring(i.start ?? 0, i.end);
    case 'slice':
      return s.slice(i.start ?? 0, i.end);
    case 'contains':
      return i.find ? s.includes(i.find) : false;
    case 'starts_with':
      return i.find ? s.startsWith(i.find) : false;
    case 'ends_with':
      return i.find ? s.endsWith(i.find) : false;
    case 'index_of':
      return i.find ? s.indexOf(i.find) : -1;
    case 'pad_start':
      return s.padStart(i.length ?? s.length, i.padChar && i.padChar.length > 0 ? i.padChar : ' ');
    case 'pad_end':
      return s.padEnd(i.length ?? s.length, i.padChar && i.padChar.length > 0 ? i.padChar : ' ');
    case 'repeat':
      return s.repeat(Math.max(0, i.length ?? 1));
    case 'reverse':
      return [...s].reverse().join('');
    case 'regex_test':
      return i.pattern ? toRegExp(i.pattern, i.flags).test(s) : false;
    case 'regex_match': {
      if (!i.pattern) return null;
      const m = toRegExp(i.pattern, i.flags).exec(s);
      if (!m) return null;
      return { match: m[0], groups: m.slice(1), named: m.groups ?? {} };
    }
    case 'regex_match_all': {
      if (!i.pattern) return [];
      const re = toRegExp(i.pattern, `${i.flags ?? ''}g`);
      return [...s.matchAll(re)].map((m) => m[0]);
    }
    case 'url_encode':
      return encodeURIComponent(s);
    case 'url_decode':
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    case 'slugify':
      return slugify(s);
    case 'default':
      return s.trim() === '' ? (i.fallback ?? '') : s;
    case 'extract_email':
      return firstMatch(s, EMAIL_RE);
    case 'extract_url':
      return firstMatch(s, URL_RE);
    case 'extract_phone':
      return firstMatch(s, PHONE_RE);
    case 'extract_number': {
      // Return the bare numeric string (thousands separators stripped) so it can
      // feed a number unit; '' when the text has no number.
      const m = firstMatch(s, NUMBER_RE);
      return m === '' ? '' : m.replace(/,/g, '');
    }
    case 'truncate': {
      const max = i.length ?? s.length;
      if (max <= 0) return '';
      if (s.length <= max) return s;
      const suffix = i.replacement ?? '…';
      // Never exceed `max` total length, even once the suffix is added.
      const keep = Math.max(0, max - suffix.length);
      return s.slice(0, keep) + suffix;
    }
    case 'remove_html':
      // Drop tags, then collapse the whitespace the tags used to separate.
      return s
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    case 'word_count': {
      const t = s.trim();
      return t === '' ? 0 : t.split(/\s+/).length;
    }
    case 'line_count':
      return s === '' ? 0 : s.split(/\r\n|\r|\n/).length;
    case 'to_ascii':
      return toAscii(s);
    case 'pluralize':
      return pluralize(s);
    default:
      return s;
  }
}

export const stringOps = defineUnit({
  key: 'string',
  displayName: 'Text / String Operations',
  description:
    'Transform or inspect text: case, trim, replace, regex, split/join, slice, pad, slugify, truncate, strip HTML, count words/lines, extract email/number/URL/phone, and more.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    operation: z.enum(OPERATIONS).default('uppercase').meta({
      title: 'Operation',
      description: 'What to do with the text',
    }),
    input: z.string().default('').meta({ title: 'Text', description: 'The input text' }),
    find: z.string().optional().meta({
      title: 'Find / Separator',
      description: 'Needle for replace/contains/index_of, or the split separator',
    }),
    replacement: z.string().optional().meta({
      title: 'Replace with / Join with',
      description: 'Replacement text (replace ops) or the join separator',
    }),
    pattern: z
      .string()
      .optional()
      .meta({
        title: 'Regex pattern',
        description: String.raw`e.g. \d+ or /\d+/i — used by regex_* operations`,
      }),
    flags: z.string().optional().meta({ title: 'Regex flags', description: 'e.g. i, g, m, s' }),
    start: z.number().int().optional().meta({ title: 'Start index' }),
    end: z.number().int().optional().meta({ title: 'End index' }),
    length: z.number().int().optional().meta({ title: 'Length / Pad-to / Repeat count' }),
    padChar: z.string().optional().meta({ title: 'Pad character', description: 'Default: space' }),
    separator: z
      .string()
      .optional()
      .meta({ title: 'Separator', description: 'split/join separator (default ",")' }),
    fallback: z
      .string()
      .optional()
      .meta({ title: 'Fallback', description: 'Value when input is empty (default op)' }),
  }),
  outputs: z.object({ result: z.unknown() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => ({ result: compute(ctx.inputs as StringOpInputs) }),
});
