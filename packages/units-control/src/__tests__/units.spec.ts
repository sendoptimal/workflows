import { describe, expect, it } from 'vitest';
import type { RunContext } from '@ncb/sdk';
import { filter, setVars, delay, branch } from '../units.js';

function makeCtx<I>(inputs: I, over: Partial<RunContext<I>> = {}): RunContext<I> {
  return { inputs, ...over } as unknown as RunContext<I>;
}

describe('filter', () => {
  it('eq → true when equal', async () => {
    expect(await filter.run(makeCtx({ left: 'a', op: 'eq', right: 'a' }))).toEqual({
      passed: true,
    });
  });

  it('eq → false when unequal', async () => {
    expect(await filter.run(makeCtx({ left: 'a', op: 'eq', right: 'b' }))).toEqual({
      passed: false,
    });
  });

  it('neq inverts eq', async () => {
    expect(await filter.run(makeCtx({ left: 1, op: 'neq', right: 2 }))).toEqual({ passed: true });
  });

  it('gt over numbers', async () => {
    expect(await filter.run(makeCtx({ left: 5, op: 'gt', right: 3 }))).toEqual({ passed: true });
    expect(await filter.run(makeCtx({ left: 3, op: 'gt', right: 5 }))).toEqual({ passed: false });
  });

  it('gt throws on non-numeric operands', async () => {
    await expect(filter.run(makeCtx({ left: 'a', op: 'gt', right: 1 }))).rejects.toThrow(/numeric/);
  });

  it('contains for substring', async () => {
    expect(
      await filter.run(makeCtx({ left: 'hello world', op: 'contains', right: 'world' })),
    ).toEqual({
      passed: true,
    });
  });

  it('contains for arrays', async () => {
    expect(await filter.run(makeCtx({ left: [1, 2, 3], op: 'contains', right: 2 }))).toEqual({
      passed: true,
    });
  });

  it('exists distinguishes null/undefined from values', async () => {
    expect(await filter.run(makeCtx({ left: null, op: 'exists' }))).toEqual({ passed: false });
    expect(await filter.run(makeCtx({ left: undefined, op: 'exists' }))).toEqual({ passed: false });
    expect(await filter.run(makeCtx({ left: 0, op: 'exists' }))).toEqual({ passed: true });
  });
});

describe('setVars', () => {
  it('returns input values verbatim', async () => {
    const values = { a: 1, b: 'two' };
    expect(await setVars.run(makeCtx({ values }))).toEqual({ values });
  });
});

describe('delay', () => {
  it('waits at least the configured ms', async () => {
    const out = await delay.run(makeCtx({ ms: 50 }));
    expect(out.delayedMs).toBeGreaterThanOrEqual(45);
  });

  it('rejects if aborted up front', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(delay.run(makeCtx({ ms: 1000 }, { abortSignal: ac.signal }))).rejects.toThrow(
      /aborted/,
    );
  });
});

describe('branch', () => {
  it('equals → "true"', async () => {
    expect(
      await branch.run(makeCtx({ value: 'hello', operator: 'equals', compareTo: 'hello' })),
    ).toEqual({ result: 'true' });
  });

  it('not equals → "false"', async () => {
    expect(
      await branch.run(makeCtx({ value: 'hello', operator: 'equals', compareTo: 'world' })),
    ).toEqual({ result: 'false' });
  });

  it('is_empty → "true" for null', async () => {
    expect(await branch.run(makeCtx({ value: null, operator: 'is_empty' }))).toEqual({
      result: 'true',
    });
  });

  it('is_not_empty → "true" for string', async () => {
    expect(await branch.run(makeCtx({ value: 'hi', operator: 'is_not_empty' }))).toEqual({
      result: 'true',
    });
  });
});
