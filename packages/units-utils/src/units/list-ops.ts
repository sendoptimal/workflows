import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

/** Stringify a lookup key safely — primitives directly, objects as JSON, never "[object Object]". */
function keyToString(key: unknown): string {
  if (key === null || key === undefined) return '';
  if (typeof key === 'string') return key;
  if (typeof key === 'number' || typeof key === 'boolean' || typeof key === 'bigint') {
    return String(key);
  }
  return JSON.stringify(key) ?? '';
}

/**
 * Lookup Table — map an input key to an output value via a simple key→value
 * table (Zapier "Formatter → Utilities → Lookup Table"). Returns the matched
 * value, or the fallback (default '') when the key is absent.
 */
export const lookupTable = defineUnit({
  key: 'lookup_table',
  displayName: 'Lookup Table',
  description:
    'Map a key to a value using a lookup table. Returns the fallback when the key is not found.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    key: z.unknown().meta({ title: 'Lookup Key', description: 'The value to look up' }),
    table: z.record(z.string(), z.unknown()).default({}).meta({
      title: 'Table',
      description: 'Key → value pairs',
    }),
    fallback: z
      .string()
      .optional()
      .meta({ title: 'Fallback', description: 'Returned when the key is missing (default empty)' }),
    caseInsensitive: z.boolean().default(false).meta({ title: 'Case-insensitive keys' }),
  }),
  outputs: z.object({ value: z.unknown(), found: z.boolean() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { key, table, fallback, caseInsensitive } = ctx.inputs;
    const lookup = keyToString(key);
    if (caseInsensitive) {
      const want = lookup.toLowerCase();
      for (const [k, v] of Object.entries(table)) {
        if (k.toLowerCase() === want) return { value: v, found: true };
      }
    } else if (Object.prototype.hasOwnProperty.call(table, lookup)) {
      return { value: table[lookup], found: true };
    }
    return { value: fallback ?? '', found: false };
  },
});

/**
 * Pick From List — select an item from an array by position (Zapier "Formatter →
 * Utilities → Pick from List"). Negative indexes count from the end. Out-of-range
 * indexes return the fallback rather than erroring.
 */
export const pickFromList = defineUnit({
  key: 'pick_from_list',
  displayName: 'Pick from List',
  description:
    'Pick an item from a list by position. Negative indexes count from the end; out-of-range returns the fallback.',
  category: 'utility',
  version: 1,
  inputs: z.object({
    list: z.array(z.unknown()).default([]).meta({ title: 'List' }),
    index: z
      .number()
      .int()
      .default(0)
      .meta({ title: 'Index', description: '0-based; -1 = last item' }),
    fallback: z
      .unknown()
      .optional()
      .meta({ title: 'Fallback', description: 'Returned when the index is out of range' }),
  }),
  outputs: z.object({ value: z.unknown(), found: z.boolean() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => {
    const { list, index, fallback } = ctx.inputs;
    const arr = Array.isArray(list) ? list : [];
    const pos = index < 0 ? arr.length + index : index;
    if (pos >= 0 && pos < arr.length) return { value: arr[pos], found: true };
    return { value: fallback ?? null, found: false };
  },
});
