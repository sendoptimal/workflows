import { describe, expect, it } from 'vitest';
import type { RunContext } from '@ncb/sdk';
import { template, text, number, json } from '../units.js';

function makeCtx<I>(inputs: I): RunContext<I> {
  return { inputs } as unknown as RunContext<I>;
}

describe('template', () => {
  it('replaces a simple path', async () => {
    expect(await template.run(makeCtx({ template: 'hi {{name}}', values: { name: 'Naga' } }))).toEqual({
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
    expect(await template.run(makeCtx({ template: '{{  name  }}', values: { name: 'x' } }))).toEqual({
      rendered: 'x',
    });
  });
});

describe('text', () => {
  it('upper', async () => {
    expect(await text.run(makeCtx({ input: 'abc', op: 'upper' as const }))).toEqual({ result: 'ABC' });
  });
  it('lower', async () => {
    expect(await text.run(makeCtx({ input: 'ABC', op: 'lower' as const }))).toEqual({ result: 'abc' });
  });
  it('trim', async () => {
    expect(await text.run(makeCtx({ input: '  x  ', op: 'trim' as const }))).toEqual({ result: 'x' });
  });
  it('length', async () => {
    expect(await text.run(makeCtx({ input: 'abcd', op: 'length' as const }))).toEqual({ result: 4 });
  });
  it('reverse', async () => {
    expect(await text.run(makeCtx({ input: 'abc', op: 'reverse' as const }))).toEqual({ result: 'cba' });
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
    await expect(number.run(makeCtx({ a: 1, op: 'div' as const, b: 0 }))).rejects.toThrow(/division/);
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

describe('json', () => {
  it('stringify', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await (json.run as any)(makeCtx({ input: { a: 1 }, pretty: false }))).toEqual({ result: '{"a":1}' });
  });
  it('pretty', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await (json.run as any)(makeCtx({ input: { a: 1 }, pretty: true }))).toEqual({ result: '{\n  "a": 1\n}' });
  });
});
