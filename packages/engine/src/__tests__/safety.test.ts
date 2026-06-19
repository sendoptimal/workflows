import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { InMemoryEventStore } from '../event-store.js';
import type { ExecutableUnit, UnitResolver } from '../executor.js';
import type { FlowGraph, FlowNode } from '../graph.js';
import { runFlow } from '../walker.js';

function makeUnit(opts: {
  unitKey: string;
  outputs?: z.ZodTypeAny;
  retry?: { maxAttempts: number; backoffMs?: number };
  run: (ctx: { inputs: unknown; attempt: number }) => unknown;
}): ExecutableUnit {
  return {
    packKey: 'test',
    packVersion: '0.1.0',
    unitKey: opts.unitKey,
    unitVersion: 1,
    inputs: z.any(),
    outputs: opts.outputs ?? z.any(),
    ...(opts.retry ? { retry: opts.retry } : {}),
    run: (ctx) => Promise.resolve(opts.run(ctx as { inputs: unknown; attempt: number })),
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

const node = (id: string, next: string | undefined): FlowNode => ({
  id,
  packKey: 'test',
  packVersion: '0.1.0',
  unitKey: 'noop',
  inputs: {},
  ...(next ? { next } : {}),
});

describe('walker — cycle protection', () => {
  it('fails with engine.cycle_detected on a next-pointer cycle instead of looping forever', async () => {
    const units = { noop: makeUnit({ unitKey: 'noop', run: () => ({}) }) };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      // n1 -> n2 -> n1 ...
      nodes: [node('n1', 'n2'), node('n2', 'n1')],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r1',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });
    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('engine.cycle_detected');
    expect(result.failedNodeId).toBe('n1');
  });

  it('does not false-positive when a loop body re-runs the same nodes per iteration', async () => {
    const seen: number[] = [];
    const units = {
      loopnode: makeUnit({ unitKey: 'loopnode', run: () => ({}) }),
      body: makeUnit({
        unitKey: 'body',
        run: (ctx) => {
          seen.push((ctx.inputs as { i: number }).i);
          return {};
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'L',
      nodes: [
        {
          id: 'L',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'loopnode',
          inputs: {},
          loop: {
            items: [10, 20, 30],
            maxIterations: 1000,
            nodes: [
              {
                id: 'b',
                packKey: 'test',
                packVersion: '0.1.0',
                unitKey: 'body',
                inputs: { i: '{{ steps.L.output.item }}' },
              },
            ],
          },
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r2',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });
    expect(result.status).toBe('succeeded');
    expect(seen).toEqual([10, 20, 30]);
  });
});

describe('executor — step timeout / abort guard', () => {
  it('fails a hung unit with engine.step_timeout instead of hanging', async () => {
    const units = {
      hang: makeUnit({ unitKey: 'hang', run: () => new Promise(() => {}) /* never resolves */ }),
    };
    const graph: FlowGraph = { startNodeId: 'n1', nodes: [node('n1', undefined)] };
    graph.nodes[0]!.unitKey = 'hang';
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r3',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
      stepTimeoutMs: 20,
    });
    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('engine.step_timeout');
    expect(result.failedNodeId).toBe('n1');
  });

  it('aborts immediately and does not retry when the signal is already aborted', async () => {
    let attempts = 0;
    const units = {
      hang: makeUnit({
        unitKey: 'hang',
        retry: { maxAttempts: 3, backoffMs: 0 },
        run: () => {
          attempts += 1;
          return new Promise(() => {});
        },
      }),
    };
    const graph: FlowGraph = { startNodeId: 'n1', nodes: [node('n1', undefined)] };
    graph.nodes[0]!.unitKey = 'hang';
    const ctl = new AbortController();
    ctl.abort();
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r4',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
      abortSignal: ctl.signal,
    });
    // An abort is a cancellation, not a business failure: the run returns
    // `aborted` (the host re-queues it to resume), and emits no terminal
    // run.failed. It is still NOT retried in-process — an aborted signal stays
    // aborted, so retrying the node is pointless.
    expect(result.status).toBe('aborted');
    expect(result.errorCode).toBe('engine.aborted');
    expect(attempts).toBeLessThanOrEqual(1);
  });
});
