import { describe, it, expect, beforeEach } from 'vitest';
import { z } from 'zod';
import { InMemoryEventStore } from '../event-store.js';
import type { ExecutableUnit, UnitResolver } from '../executor.js';
import type { FlowGraph, FlowNode } from '../graph.js';
import { runFlow } from '../walker.js';

function makeUnit(opts: {
  unitKey: string;
  run: (ctx: { inputs: unknown }) => unknown;
}): ExecutableUnit {
  return {
    packKey: 'test',
    packVersion: '0.1.0',
    unitKey: opts.unitKey,
    unitVersion: 1,
    inputs: z.any(),
    outputs: z.any(),
    run: (ctx) => Promise.resolve(opts.run(ctx as { inputs: unknown })),
  };
}

function makeResolver(map: Record<string, ExecutableUnit>): UnitResolver {
  return {
    resolve(node: FlowNode): ExecutableUnit {
      const u = map[node.unitKey];
      if (!u) throw new Error(`no unit registered for "${node.unitKey}"`);
      return u;
    },
  };
}

describe('runFlow — loop (for-each)', () => {
  // Records each value the per-item action receives.
  const seen: unknown[] = [];
  const trail: string[] = [];
  const units = {
    trigger: makeUnit({
      unitKey: 'trigger',
      run: () => {
        trail.push('trigger');
        return { rows: ['a', 'b', 'c'] };
      },
    }),
    loopNode: makeUnit({ unitKey: 'loopNode', run: () => ({}) }),
    perItem: makeUnit({
      unitKey: 'perItem',
      run: ({ inputs }) => {
        seen.push((inputs as { v: unknown }).v);
        return {};
      },
    }),
    after: makeUnit({
      unitKey: 'after',
      run: ({ inputs }) => {
        trail.push(`after:${String((inputs as { c: unknown }).c)}`);
        return {};
      },
    }),
  };
  beforeEach(() => {
    seen.length = 0;
    trail.length = 0;
  });

  it('runs the sub-chain once per item, exposing the current item', async () => {
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'trigger',
          inputs: {},
          next: 'loop',
        },
        {
          id: 'loop',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'loopNode',
          inputs: {},
          next: 'done',
          loop: {
            items: '{{ steps.n1.output.rows }}',
            maxIterations: 1000,
            nodes: [
              {
                id: 'body',
                packKey: 'test',
                packVersion: '0.1.0',
                unitKey: 'perItem',
                inputs: { v: '{{ steps.loop.output.item }}' },
              },
            ],
          },
        },
        // Reads the loop summary output after iterations complete.
        {
          id: 'done',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'after',
          inputs: { c: '{{ steps.loop.output.count }}' },
        },
      ],
    };

    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-loop',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });

    expect(result.status).toBe('succeeded');
    expect(seen).toEqual(['a', 'b', 'c']);
    // After the loop, the node output is a summary { count } the next step can read.
    expect(trail).toEqual(['trigger', 'after:3']);
  });

  it('exposes index / isFirst / isLast per iteration', async () => {
    const meta: { index: unknown; isFirst: unknown; isLast: unknown }[] = [];
    const capture = makeUnit({
      unitKey: 'capture',
      run: ({ inputs }) => {
        meta.push(inputs as { index: unknown; isFirst: unknown; isLast: unknown });
        return {};
      },
    });
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'trigger',
          inputs: {},
          next: 'loop',
        },
        {
          id: 'loop',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'loopNode',
          inputs: {},
          loop: {
            items: '{{ steps.n1.output.rows }}',
            maxIterations: 1000,
            nodes: [
              {
                id: 'body',
                packKey: 'test',
                packVersion: '0.1.0',
                unitKey: 'capture',
                inputs: {
                  index: '{{ steps.loop.output.index }}',
                  isFirst: '{{ steps.loop.output.isFirst }}',
                  isLast: '{{ steps.loop.output.isLast }}',
                },
              },
            ],
          },
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-loop-meta',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver({ ...units, capture }),
    });
    expect(result.status).toBe('succeeded');
    expect(meta).toEqual([
      { index: 0, isFirst: true, isLast: false },
      { index: 1, isFirst: false, isLast: false },
      { index: 2, isFirst: false, isLast: true },
    ]);
  });

  it('empty array → zero iterations, run still completes and continues', async () => {
    const emptyTrigger = makeUnit({ unitKey: 'trigger', run: () => ({ rows: [] }) });
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'trigger',
          inputs: {},
          next: 'loop',
        },
        {
          id: 'loop',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'loopNode',
          inputs: {},
          next: 'done',
          loop: {
            items: '{{ steps.n1.output.rows }}',
            maxIterations: 1000,
            nodes: [
              {
                id: 'body',
                packKey: 'test',
                packVersion: '0.1.0',
                unitKey: 'perItem',
                inputs: { v: '{{ steps.loop.output.item }}' },
              },
            ],
          },
        },
        {
          id: 'done',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'after',
          inputs: { c: '{{ steps.loop.output.count }}' },
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-loop-empty',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver({ ...units, trigger: emptyTrigger }),
    });
    expect(result.status).toBe('succeeded');
    expect(seen).toEqual([]);
    expect(trail).toEqual(['after:0']);
  });

  it('respects maxIterations cap', async () => {
    const bigTrigger = makeUnit({ unitKey: 'trigger', run: () => ({ rows: [1, 2, 3, 4, 5] }) });
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'trigger',
          inputs: {},
          next: 'loop',
        },
        {
          id: 'loop',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'loopNode',
          inputs: {},
          loop: {
            items: '{{ steps.n1.output.rows }}',
            maxIterations: 2,
            nodes: [
              {
                id: 'body',
                packKey: 'test',
                packVersion: '0.1.0',
                unitKey: 'perItem',
                inputs: { v: '{{ steps.loop.output.item }}' },
              },
            ],
          },
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-loop-cap',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver({ ...units, trigger: bigTrigger }),
    });
    expect(result.status).toBe('succeeded');
    expect(seen).toEqual([1, 2]);
  });

  it('a failing iteration stops the whole run', async () => {
    const boom = makeUnit({
      unitKey: 'perItem',
      run: ({ inputs }) => {
        const v = (inputs as { v: number }).v;
        if (v === 2) throw new Error('boom');
        seen.push(v);
        return {};
      },
    });
    const numTrigger = makeUnit({ unitKey: 'trigger', run: () => ({ rows: [1, 2, 3] }) });
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'trigger',
          inputs: {},
          next: 'loop',
        },
        {
          id: 'loop',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'loopNode',
          inputs: {},
          next: 'done',
          loop: {
            items: '{{ steps.n1.output.rows }}',
            maxIterations: 1000,
            nodes: [
              {
                id: 'body',
                packKey: 'test',
                packVersion: '0.1.0',
                unitKey: 'perItem',
                inputs: { v: '{{ steps.loop.output.item }}' },
              },
            ],
          },
        },
        { id: 'done', packKey: 'test', packVersion: '0.1.0', unitKey: 'after', inputs: { c: '0' } },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-loop-fail',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver({ ...units, perItem: boom, trigger: numTrigger }),
    });
    expect(result.status).toBe('failed');
    expect(result.failedNodeId).toBe('body');
    expect(seen).toEqual([1]); // 1 ran, 2 threw, 3 never reached, done never ran
    expect(trail).toEqual([]);
  });

  it('non-array items is a clean engine failure', async () => {
    const badTrigger = makeUnit({ unitKey: 'trigger', run: () => ({ rows: 'not-an-array' }) });
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'trigger',
          inputs: {},
          next: 'loop',
        },
        {
          id: 'loop',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'loopNode',
          inputs: {},
          loop: { items: '{{ steps.n1.output.rows }}', maxIterations: 1000, nodes: [] },
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-loop-bad',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver({ ...units, trigger: badTrigger }),
    });
    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('engine.loop_invalid_items');
  });
});
