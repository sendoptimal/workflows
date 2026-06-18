import { describe, it, expect } from 'vitest';
import { stringOps } from '../string-ops.js';

// Thin helper: invoke the unit's run with just the inputs it reads.
function run(inputs: Record<string, unknown>): Promise<{ result: unknown }> {
  return stringOps.run({ inputs } as Parameters<typeof stringOps.run>[0]);
}

describe('string ops unit', () => {
  it('case + trim', async () => {
    expect((await run({ operation: 'uppercase', input: 'ab' })).result).toBe('AB');
    expect((await run({ operation: 'lowercase', input: 'AB' })).result).toBe('ab');
    expect((await run({ operation: 'capitalize', input: 'hello' })).result).toBe('Hello');
    expect((await run({ operation: 'title_case', input: 'hello world' })).result).toBe(
      'Hello World',
    );
    expect((await run({ operation: 'trim', input: '  x  ' })).result).toBe('x');
  });

  it('replace + regex_replace', async () => {
    expect(
      (await run({ operation: 'replace_all', input: 'a-b-c', find: '-', replacement: '_' })).result,
    ).toBe('a_b_c');
    expect(
      (
        await run({
          operation: 'regex_replace',
          input: 'a1b2',
          pattern: String.raw`\d`,
          replacement: '#',
        })
      ).result,
    ).toBe('a#b#');
    expect(
      (await run({ operation: 'regex_replace', input: 'a1b2', pattern: '/\\d/' })).result,
    ).toBe('ab');
  });

  it('split / join / slice / length', async () => {
    expect((await run({ operation: 'split', input: 'a,b,c' })).result).toEqual(['a', 'b', 'c']);
    expect((await run({ operation: 'join', input: '["a","b"]', replacement: '-' })).result).toBe(
      'a-b',
    );
    expect((await run({ operation: 'slice', input: 'hello', start: 1, end: 3 })).result).toBe('el');
    expect((await run({ operation: 'length', input: 'hello' })).result).toBe(5);
  });

  it('predicates + regex_test/match', async () => {
    expect((await run({ operation: 'contains', input: 'hello', find: 'ell' })).result).toBe(true);
    expect((await run({ operation: 'starts_with', input: 'hello', find: 'he' })).result).toBe(true);
    expect(
      (await run({ operation: 'regex_test', input: 'order #42', pattern: String.raw`#\d+` }))
        .result,
    ).toBe(true);
    expect(
      (await run({ operation: 'regex_match_all', input: 'a1 b2 c3', pattern: String.raw`\d` }))
        .result,
    ).toEqual(['1', '2', '3']);
  });

  it('slugify + pad + default', async () => {
    expect((await run({ operation: 'slugify', input: 'Hello, World!' })).result).toBe(
      'hello-world',
    );
    expect(
      (await run({ operation: 'pad_start', input: '7', length: 3, padChar: '0' })).result,
    ).toBe('007');
    expect((await run({ operation: 'default', input: '   ', fallback: 'n/a' })).result).toBe('n/a');
  });

  it('extractors return first match or empty string', async () => {
    expect(
      (await run({ operation: 'extract_email', input: 'reach me at a.b+x@mail.co today' })).result,
    ).toBe('a.b+x@mail.co');
    expect((await run({ operation: 'extract_email', input: 'no address here' })).result).toBe('');
    expect(
      (await run({ operation: 'extract_url', input: 'see https://x.com/p?q=1 now' })).result,
    ).toBe('https://x.com/p?q=1');
    expect(
      (await run({ operation: 'extract_number', input: 'total was 1,234.50 USD' })).result,
    ).toBe('1234.50');
    expect((await run({ operation: 'extract_number', input: 'temp -7 degrees' })).result).toBe(
      '-7',
    );
    expect((await run({ operation: 'extract_number', input: 'nothing' })).result).toBe('');
    expect(
      (await run({ operation: 'extract_phone', input: 'call +1 (555) 123-4567 asap' })).result,
    ).toBe('+1 (555) 123-4567');
  });

  it('truncate respects max length including suffix', async () => {
    expect((await run({ operation: 'truncate', input: 'hello world', length: 8 })).result).toBe(
      'hello w…',
    );
    expect((await run({ operation: 'truncate', input: 'hi', length: 8 })).result).toBe('hi');
    expect(
      (await run({ operation: 'truncate', input: 'hello world', length: 7, replacement: '...' }))
        .result,
    ).toBe('hell...');
  });

  it('remove_html / counts / to_ascii / pluralize', async () => {
    expect((await run({ operation: 'remove_html', input: '<p>Hi <b>there</b></p>' })).result).toBe(
      'Hi there',
    );
    expect((await run({ operation: 'word_count', input: '  one two   three ' })).result).toBe(3);
    expect((await run({ operation: 'word_count', input: '   ' })).result).toBe(0);
    expect((await run({ operation: 'line_count', input: 'a\nb\r\nc' })).result).toBe(3);
    expect((await run({ operation: 'to_ascii', input: 'café ünïcode ™' })).result).toBe(
      'cafe unicode TM',
    );
    expect((await run({ operation: 'pluralize', input: 'box' })).result).toBe('boxes');
    expect((await run({ operation: 'pluralize', input: 'city' })).result).toBe('cities');
    expect((await run({ operation: 'pluralize', input: 'cat' })).result).toBe('cats');
  });
});
