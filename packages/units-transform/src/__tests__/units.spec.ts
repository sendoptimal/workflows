import { describe, expect, it } from 'vitest';
import type { RunContext } from '@ncb/sdk';
import {
  template,
  text,
  number,
  json,
  numberMath,
  numberRandom,
  numberFormula,
  dateAdd,
  dateCompare,
} from '../units.js';

function makeCtx<I>(inputs: I): RunContext<I> {
  return { inputs } as unknown as RunContext<I>;
}

describe('template', () => {
  it('replaces a simple path', async () => {
    expect(
      await template.run(makeCtx({ template: 'hi {{name}}', values: { name: 'Naga' } })),
    ).toEqual({
      rendered: 'hi Naga',
    });
  });

  it('walks a nested path', async () => {
    expect(
      await template.run(makeCtx({ template: 'u={{user.name}}', values: { user: { name: 'x' } } })),
    ).toEqual({ rendered: 'u=x' });
  });

  it('substitutes missing paths with empty string', async () => {
    expect(await template.run(makeCtx({ template: 'x={{missing}}', values: {} }))).toEqual({
      rendered: 'x=',
    });
  });

  it('JSON-stringifies object values', async () => {
    expect(await template.run(makeCtx({ template: '{{o}}', values: { o: { a: 1 } } }))).toEqual({
      rendered: '{"a":1}',
    });
  });

  it('stringifies primitives', async () => {
    expect(await template.run(makeCtx({ template: '{{n}}', values: { n: 42 } }))).toEqual({
      rendered: '42',
    });
  });

  it('trims whitespace inside braces', async () => {
    expect(
      await template.run(makeCtx({ template: '{{  name  }}', values: { name: 'x' } })),
    ).toEqual({
      rendered: 'x',
    });
  });
});

describe('text', () => {
  it('upper', async () => {
    expect(await text.run(makeCtx({ input: 'abc', op: 'upper' as const }))).toEqual({
      result: 'ABC',
    });
  });
  it('lower', async () => {
    expect(await text.run(makeCtx({ input: 'ABC', op: 'lower' as const }))).toEqual({
      result: 'abc',
    });
  });
  it('trim', async () => {
    expect(await text.run(makeCtx({ input: '  x  ', op: 'trim' as const }))).toEqual({
      result: 'x',
    });
  });
  it('length', async () => {
    expect(await text.run(makeCtx({ input: 'abcd', op: 'length' as const }))).toEqual({
      result: 4,
    });
  });
  it('reverse', async () => {
    expect(await text.run(makeCtx({ input: 'abc', op: 'reverse' as const }))).toEqual({
      result: 'cba',
    });
  });
  it('split with custom delimiter', async () => {
    expect(await text.run(makeCtx({ input: 'a|b|c', op: 'split' as const, arg1: '|' }))).toEqual({
      result: ['a', 'b', 'c'],
    });
  });
  it('replaceAll', async () => {
    expect(
      await text.run(makeCtx({ input: 'aaa', op: 'replace' as const, arg1: 'a', arg2: 'b' })),
    ).toEqual({ result: 'bbb' });
  });
});

describe('number', () => {
  it('add', async () => {
    expect(await number.run(makeCtx({ a: 1, op: 'add' as const, b: 2 }))).toEqual({ result: 3 });
  });
  it('sub', async () => {
    expect(await number.run(makeCtx({ a: 5, op: 'sub' as const, b: 3 }))).toEqual({ result: 2 });
  });
  it('mul', async () => {
    expect(await number.run(makeCtx({ a: 4, op: 'mul' as const, b: 3 }))).toEqual({ result: 12 });
  });
  it('div', async () => {
    expect(await number.run(makeCtx({ a: 10, op: 'div' as const, b: 4 }))).toEqual({ result: 2.5 });
  });
  it('div by zero throws', async () => {
    await expect(number.run(makeCtx({ a: 1, op: 'div' as const, b: 0 }))).rejects.toThrow(
      /division/,
    );
  });
  it('round/floor/ceil/abs', async () => {
    expect(await number.run(makeCtx({ a: 1.7, op: 'round' as const }))).toEqual({ result: 2 });
    expect(await number.run(makeCtx({ a: 1.7, op: 'floor' as const }))).toEqual({ result: 1 });
    expect(await number.run(makeCtx({ a: 1.2, op: 'ceil' as const }))).toEqual({ result: 2 });
    expect(await number.run(makeCtx({ a: -3, op: 'abs' as const }))).toEqual({ result: 3 });
  });
  it('binary op without b throws', async () => {
    await expect(number.run(makeCtx({ a: 1, op: 'add' as const }))).rejects.toThrow(/requires b/);
  });
});

describe('number_math', () => {
  const run = (i: Record<string, unknown>) =>
    (numberMath.run as (c: RunContext<unknown>) => Promise<{ result: number }>)(makeCtx(i));

  it('aggregates a list', async () => {
    expect((await run({ operation: 'sum', values: [1, 2, 3] })).result).toBe(6);
    expect((await run({ operation: 'average', values: [2, 4, 6] })).result).toBe(4);
    expect((await run({ operation: 'min', values: [5, 1, 3] })).result).toBe(1);
    expect((await run({ operation: 'max', values: [5, 1, 3] })).result).toBe(5);
    expect((await run({ operation: 'multiply', values: [2, 3, 4] })).result).toBe(24);
  });

  it('left-to-right for subtract/divide and coerces strings', async () => {
    expect((await run({ operation: 'subtract', values: [10, 3, 2] })).result).toBe(5);
    expect((await run({ operation: 'divide', values: ['100', '4', '5'] })).result).toBe(5);
    expect((await run({ operation: 'add', a: 1, b: 2, values: ['1,000'] })).result).toBe(1003);
  });

  it('throws on divide-by-zero, no operands, and unparseable values', async () => {
    await expect(run({ operation: 'divide', values: [1, 0] })).rejects.toThrow(/division by zero/);
    await expect(run({ operation: 'sum', values: [] })).rejects.toThrow(/no numeric operands/);
    await expect(run({ operation: 'sum', values: ['abc'] })).rejects.toThrow(/cannot parse/);
  });
});

describe('number_random', () => {
  const run = (i: Record<string, unknown>) =>
    (numberRandom.run as (c: RunContext<unknown>) => Promise<{ result: number }>)(makeCtx(i));

  it('stays within inclusive bounds', async () => {
    for (let k = 0; k < 50; k++) {
      const { result } = await run({ min: 5, max: 10, decimals: 0 });
      expect(result).toBeGreaterThanOrEqual(5);
      expect(result).toBeLessThanOrEqual(10);
      expect(Number.isInteger(result)).toBe(true);
    }
  });

  it('tolerates swapped bounds', async () => {
    const { result } = await run({ min: 10, max: 0, decimals: 2 });
    expect(result).toBeGreaterThanOrEqual(0);
    expect(result).toBeLessThanOrEqual(10);
  });
});

describe('number_formula', () => {
  const run = (i: Record<string, unknown>) =>
    (numberFormula.run as (c: RunContext<unknown>) => Promise<{ result: number }>)(makeCtx(i));

  it('respects precedence and parentheses', async () => {
    expect((await run({ formula: '1 + 2 * 3', variables: {} })).result).toBe(7);
    expect((await run({ formula: '(1 + 2) * 3', variables: {} })).result).toBe(9);
    expect((await run({ formula: '2 ^ 3 ^ 2', variables: {} })).result).toBe(512); // right-assoc
    expect((await run({ formula: '-3 + 5', variables: {} })).result).toBe(2);
  });

  it('substitutes variables and constants', async () => {
    expect(
      (
        await run({
          formula: '(price * qty) * (1 - discount)',
          variables: { price: 10, qty: 3, discount: 0.1 },
        })
      ).result,
    ).toBeCloseTo(27);
    expect((await run({ formula: 'pi * 2', variables: {} })).result).toBeCloseTo(Math.PI * 2);
  });

  it('throws on bad input', async () => {
    await expect(run({ formula: '1 / 0', variables: {} })).rejects.toThrow(/division by zero/);
    await expect(run({ formula: 'a + 1', variables: {} })).rejects.toThrow(/unknown variable/);
    await expect(run({ formula: '1 + ', variables: {} })).rejects.toThrow(/malformed/);
    await expect(run({ formula: '(1 + 2', variables: {} })).rejects.toThrow(/parentheses/);
    await expect(run({ formula: '1 & 2', variables: {} })).rejects.toThrow(/unexpected character/);
  });
});

describe('date_add', () => {
  const run = (i: Record<string, unknown>) =>
    (dateAdd.run as (c: RunContext<unknown>) => Promise<{ result: string; timestamp: number }>)(
      makeCtx(i),
    );

  it('adds and subtracts fixed units', async () => {
    expect(
      (await run({ date: '2024-01-01T00:00:00.000Z', amount: 2, unit: 'days', direction: 'add' }))
        .result,
    ).toBe('2024-01-03T00:00:00.000Z');
    expect(
      (
        await run({
          date: '2024-01-01T00:00:00.000Z',
          amount: 1,
          unit: 'hours',
          direction: 'subtract',
        })
      ).result,
    ).toBe('2023-12-31T23:00:00.000Z');
  });

  it('clamps month overflow', async () => {
    // Jan 31 + 1 month → Feb 29 (2024 is a leap year)
    expect(
      (await run({ date: '2024-01-31T00:00:00.000Z', amount: 1, unit: 'months', direction: 'add' }))
        .result,
    ).toBe('2024-02-29T00:00:00.000Z');
  });

  it('throws on invalid date', async () => {
    await expect(
      run({ date: 'not-a-date', amount: 1, unit: 'days', direction: 'add' }),
    ).rejects.toThrow(/invalid date/);
  });
});

describe('date_compare', () => {
  const run = (i: Record<string, unknown>) =>
    (dateCompare.run as (c: RunContext<unknown>) => Promise<Record<string, unknown>>)(makeCtx(i));

  it('orders and measures the gap', async () => {
    const r = await run({ date1: '2024-01-01T00:00:00Z', date2: '2024-01-04T00:00:00Z' });
    expect(r.comparison).toBe('before');
    expect(r.diffDays).toBe(-3);
    expect(r.absDays).toBe(3);
  });

  it('detects equality', async () => {
    const r = await run({ date1: '2024-01-01T00:00:00Z', date2: '2024-01-01T00:00:00Z' });
    expect(r.comparison).toBe('equal');
    expect(r.diffMs).toBe(0);
  });
});

describe('json', () => {
  it('stringify', async () => {
    expect(
      await (json.run as (c: RunContext<unknown>) => Promise<{ result: string }>)(
        makeCtx({ input: { a: 1 }, pretty: false }),
      ),
    ).toEqual({
      result: '{"a":1}',
    });
  });
  it('pretty', async () => {
    expect(
      await (json.run as (c: RunContext<unknown>) => Promise<{ result: string }>)(
        makeCtx({ input: { a: 1 }, pretty: true }),
      ),
    ).toEqual({
      result: '{\n  "a": 1\n}',
    });
  });
});
