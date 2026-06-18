import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { InMemoryEventStore } from '../event-store.js';
import type { ExecutableUnit, UnitResolver } from '../executor.js';
import type { FlowGraph, FlowNode } from '../graph.js';
import { fold } from '../fold.js';
import { runFlow } from '../walker.js';

/**
 * Build an `ExecutableUnit` whose `inputs`/`outputs` use real zod schemas
 * so the executor's safeParse paths execute realistically.
 */
function makeUnit(opts: {
  packKey?: string;
  packVersion?: string;
  unitKey: string;
  unitVersion?: number;
  inputs?: z.ZodTypeAny;
  outputs?: z.ZodTypeAny;
  retry?: { maxAttempts: number; backoffMs?: number };
  run: (ctx: { inputs: unknown; attempt: number }) => unknown;
}): ExecutableUnit {
  return {
    packKey: opts.packKey ?? 'test',
    packVersion: opts.packVersion ?? '0.1.0',
    unitKey: opts.unitKey,
    unitVersion: opts.unitVersion ?? 1,
    inputs: opts.inputs ?? z.any(),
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

describe('runFlow — happy path linear chain', () => {
  it('runs nodes in order, passes outputs via expressions, emits canonical events', async () => {
    const units = {
      greet: makeUnit({
        unitKey: 'greet',
        inputs: z.object({ name: z.string() }),
        outputs: z.object({ greeting: z.string() }),
        run: ({ inputs }) => ({ greeting: `hi ${(inputs as { name: string }).name}` }),
      }),
      shout: makeUnit({
        unitKey: 'shout',
        inputs: z.object({ text: z.string() }),
        outputs: z.object({ loud: z.string() }),
        run: ({ inputs }) => ({ loud: (inputs as { text: string }).text.toUpperCase() }),
      }),
    };

    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'greet',
          inputs: { name: 'Meera' },
          next: 'n2',
        },
        {
          id: 'n2',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'shout',
          inputs: { text: '{{ steps.n1.output.greeting }}' },
        },
      ],
    };

    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r1',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });

    expect(result.status).toBe('succeeded');
    const types = (await events.list('r1')).map((e) => e.type);
    expect(types).toEqual([
      'run.started',
      'step.started',
      'step.completed',
      'step.started',
      'step.completed',
      'run.completed',
    ]);

    const proj = fold(await events.list('r1'));
    expect(proj.run.status).toBe('succeeded');
    expect(proj.steps).toHaveLength(2);
    expect(proj.steps[0]!.output).toEqual({ greeting: 'hi Meera' });
    expect(proj.steps[1]!.input).toEqual({ text: 'hi Meera' });
    expect(proj.steps[1]!.output).toEqual({ loud: 'HI MEERA' });
    expect(proj.run.taskCount).toBe(2);
  });
});

describe('runFlow — unit-declared retry policy', () => {
  it('retries using the UNIT default when the node has no retry config', async () => {
    let calls = 0;
    const units = {
      flaky: makeUnit({
        unitKey: 'flaky',
        // The unit owns its step's retry behavior — no node.retry below.
        retry: { maxAttempts: 3, backoffMs: 0 },
        run: () => {
          calls += 1;
          if (calls < 3) throw new Error('transient');
          return { ok: true };
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [{ id: 'n1', packKey: 'test', packVersion: '0.1.0', unitKey: 'flaky', inputs: {} }],
    };
    const result = await runFlow({
      runId: 'r-unit-retry',
      orgId: 'o1',
      graph,
      events: new InMemoryEventStore(),
      resolver: makeResolver(units),
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('succeeded');
    expect(calls).toBe(3);
  });

  it('node.retry overrides the unit default', async () => {
    let calls = 0;
    const units = {
      flaky: makeUnit({
        unitKey: 'flaky',
        retry: { maxAttempts: 5, backoffMs: 0 }, // unit would allow 5…
        run: () => {
          calls += 1;
          throw new Error('always fails');
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'flaky',
          inputs: {},
          retry: { maxAttempts: 2, backoffMs: 0 }, // …but the flow caps at 2.
        },
      ],
    };
    const result = await runFlow({
      runId: 'r-override',
      orgId: 'o1',
      graph,
      events: new InMemoryEventStore(),
      resolver: makeResolver(units),
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('failed');
    expect(calls).toBe(2);
  });
});

describe('runFlow — onError: continue (failure branching)', () => {
  it('does not halt; records an error envelope and runs the next step', async () => {
    const trail: string[] = [];
    let captured: unknown;
    const units = {
      boom: makeUnit({
        unitKey: 'boom',
        run: () => {
          trail.push('boom');
          throw new Error('kaboom');
        },
      }),
      after: makeUnit({
        unitKey: 'after',
        run: ({ inputs }) => {
          trail.push('after');
          captured = inputs;
          return { ok: true };
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'boom',
          inputs: {},
          onError: 'continue',
          next: 'n2',
        },
        {
          id: 'n2',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'after',
          // Pull the failed step's error envelope so we can assert it's branchable.
          inputs: { ok: '{{ steps.n1.output.ok }}', err: '{{ steps.n1.output.error.message }}' },
        },
      ],
    };
    const result = await runFlow({
      runId: 'r-onerror',
      orgId: 'o1',
      graph,
      events: new InMemoryEventStore(),
      resolver: makeResolver(units),
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('succeeded');
    expect(trail).toEqual(['boom', 'after']);
    expect(captured).toEqual({ ok: false, err: 'kaboom' });
  });

  it('default (halt) still stops the run on failure', async () => {
    const trail: string[] = [];
    const units = {
      boom: makeUnit({
        unitKey: 'boom',
        run: () => {
          trail.push('boom');
          throw new Error('kaboom');
        },
      }),
      after: makeUnit({
        unitKey: 'after',
        run: () => {
          trail.push('after');
          return {};
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'boom',
          inputs: {},
          next: 'n2',
        },
        { id: 'n2', packKey: 'test', packVersion: '0.1.0', unitKey: 'after', inputs: {} },
      ],
    };
    const result = await runFlow({
      runId: 'r-halt',
      orgId: 'o1',
      graph,
      events: new InMemoryEventStore(),
      resolver: makeResolver(units),
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('failed');
    expect(trail).toEqual(['boom']);
  });
});

describe('runFlow — retry semantics', () => {
  it('retries a flaky unit up to maxAttempts and succeeds on a later attempt', async () => {
    let calls = 0;
    const units = {
      flaky: makeUnit({
        unitKey: 'flaky',
        inputs: z.object({}),
        outputs: z.object({ ok: z.boolean() }),
        run: () => {
          calls += 1;
          if (calls < 3) throw new Error('transient');
          return { ok: true };
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'flaky',
          inputs: {},
          retry: { maxAttempts: 3, backoffMs: 0 },
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-retry',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('succeeded');
    expect(calls).toBe(3);
    const evs = await events.list('r-retry');
    const types = evs.map((e) => e.type);
    expect(types).toEqual([
      'run.started',
      'step.started',
      'step.failed',
      'step.retried',
      'step.started',
      'step.failed',
      'step.retried',
      'step.started',
      'step.completed',
      'run.completed',
    ]);
  });

  it('emits run.failed when all attempts exhaust', async () => {
    const units = {
      always: makeUnit({
        unitKey: 'always',
        inputs: z.object({}),
        outputs: z.any(),
        run: () => {
          throw new Error('boom');
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'always',
          inputs: {},
          retry: { maxAttempts: 2, backoffMs: 0 },
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-fail',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('failed');
    expect(result.failedNodeId).toBe('n1');
    const proj = fold(await events.list('r-fail'));
    expect(proj.run.status).toBe('failed');
    expect(proj.steps).toHaveLength(2);
    expect(proj.steps.every((s) => s.status === 'failed')).toBe(true);
  });

  it('does not retry non-retryable engine errors (bad input)', async () => {
    const units = {
      strict: makeUnit({
        unitKey: 'strict',
        inputs: z.object({ n: z.number() }),
        outputs: z.any(),
        run: () => ({}),
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'strict',
          inputs: { n: 'not-a-number' },
          retry: { maxAttempts: 5, backoffMs: 0 },
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-bad',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });
    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('engine.input_invalid');
    const failedCount = (await events.list('r-bad')).filter((e) => e.type === 'step.failed').length;
    expect(failedCount).toBe(1);
  });
});

describe('runFlow — unknown unit', () => {
  it('emits run.failed when resolver cannot resolve a node', async () => {
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'missing',
          inputs: {},
        },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-missing',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver({}),
    });
    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('engine.unit_not_found');
  });
});

describe('runFlow — 401 auth retry', () => {
  it('retries once after auth_failed by reloading the connection', async () => {
    const { HttpAuthError } = await import('@ncb/sdk');
    let callCount = 0;
    const units = {
      fetch_user: makeUnit({
        unitKey: 'fetch_user',
        inputs: z.any(),
        outputs: z.any(),
        run: () => {
          callCount += 1;
          if (callCount === 1) {
            throw new HttpAuthError('HTTP 401 Unauthorized', 401);
          }
          return { user: 'Alice' };
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'fetch_user',
          inputs: {},
          connectionId: 'conn-1',
        },
      ],
    };
    let loaderCalls = 0;
    const connectionLoader = (_id: string) => {
      loaderCalls += 1;
      return Promise.resolve({ accessToken: `token-v${loaderCalls}` });
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-auth-retry',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
      connectionLoader,
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('succeeded');
    // Unit was called twice: once with 401, once after refresh
    expect(callCount).toBe(2);
    // Connection loader was called twice: initial load + refresh
    expect(loaderCalls).toBe(2);
    // Check retry event was emitted with auth_refresh reason
    const retryEvents = events.snapshot().filter((e) => e.type === 'step.retried');
    expect(retryEvents.length).toBe(1);
    expect((retryEvents[0]!.payload as { reason?: string }).reason).toBe('auth_refresh');
  });

  it('fails after auth retry if refresh does not help', async () => {
    const { HttpAuthError } = await import('@ncb/sdk');
    const units = {
      fetch_user: makeUnit({
        unitKey: 'fetch_user',
        inputs: z.any(),
        outputs: z.any(),
        run: () => {
          throw new HttpAuthError('HTTP 401 Unauthorized', 401);
        },
      }),
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'fetch_user',
          inputs: {},
          connectionId: 'conn-1',
        },
      ],
    };
    const connectionLoader = () => Promise.resolve({ accessToken: 'stale' });
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-auth-fail',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
      connectionLoader,
      sleepFn: () => Promise.resolve(),
    });
    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('engine.auth_failed');
  });
});
