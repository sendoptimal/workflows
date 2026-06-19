import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { InMemoryEventStore } from '../event-store.js';
import type { ExecutableUnit, UnitResolver } from '../executor.js';
import type { FlowGraph, FlowNode } from '../graph.js';
import { runFlow } from '../walker.js';

/** A unit that records every invocation so tests can assert it did/didn't run. */
function countingUnit(calls: string[], unitKey: string): ExecutableUnit {
  return {
    packKey: 'test',
    packVersion: '0.1.0',
    unitKey,
    unitVersion: 1,
    inputs: z.any(),
    outputs: z.any(),
    run: (ctx) => {
      calls.push(unitKey);
      return Promise.resolve({ ran: unitKey, input: (ctx as { inputs: unknown }).inputs });
    },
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

const node = (id: string, next?: string, extra: Partial<FlowNode> = {}): FlowNode => ({
  id,
  packKey: 'test',
  packVersion: '0.1.0',
  unitKey: id,
  inputs: {},
  ...(next ? { next } : {}),
  ...extra,
});

describe('resume / step memoization', () => {
  it('skips steps that completed in a prior attempt and reuses their output', async () => {
    const calls: string[] = [];
    const graph: FlowGraph = {
      startNodeId: 'a',
      nodes: [node('a', 'b'), node('b', 'c'), node('c')],
    };
    const events = new InMemoryEventStore();
    const resolver = makeResolver({
      a: countingUnit(calls, 'a'),
      b: countingUnit(calls, 'b'),
      c: countingUnit(calls, 'c'),
    });

    const result = await runFlow({
      runId: 'r1',
      orgId: 'o1',
      graph,
      events,
      resolver,
      // a and b already succeeded last attempt; only c should run now.
      priorOutputs: { a: { ran: 'a' }, b: { ran: 'b' } },
    });

    expect(result.status).toBe('succeeded');
    expect(calls).toEqual(['c']); // a and b NOT re-executed
    // The skipped steps are recorded as replayed completions.
    const replayed = events
      .snapshot()
      .filter((e) => e.type === 'step.completed' && (e.payload as { replayed?: boolean }).replayed);
    expect(replayed.map((e) => e.nodeId).sort()).toEqual(['a', 'b']);
  });

  it('does NOT re-fire an already-completed side-effecting step on retry', async () => {
    const sideEffects: string[] = [];
    const graph: FlowGraph = { startNodeId: 'send', nodes: [node('send', 'after'), node('after')] };
    const events = new InMemoryEventStore();
    const resolver = makeResolver({
      send: {
        packKey: 'test',
        packVersion: '0.1.0',
        unitKey: 'send',
        unitVersion: 1,
        inputs: z.any(),
        outputs: z.any(),
        run: () => {
          sideEffects.push('charged');
          return Promise.resolve({ ok: true });
        },
      },
      after: countingUnit([], 'after'),
    });

    await runFlow({
      runId: 'r2',
      orgId: 'o1',
      graph,
      events,
      resolver,
      priorOutputs: { send: { ok: true } }, // charge already happened
    });

    expect(sideEffects).toEqual([]); // the charge did not fire a second time
  });

  it('re-runs a loop whose body nodes are (wrongly) present in priorOutputs', async () => {
    // Loop-body nodes must never be replayed: their persisted output is only the
    // last iteration's. So a body node in priorOutputs is ignored and the loop runs.
    const calls: string[] = [];
    const loopNode = node('loop', undefined, {
      loop: { items: ['x', 'y'], maxIterations: 10, nodes: [node('body')] },
    });
    const graph: FlowGraph = { startNodeId: 'loop', nodes: [loopNode] };
    const events = new InMemoryEventStore();
    const resolver = makeResolver({
      loop: countingUnit(calls, 'loop'),
      body: countingUnit(calls, 'body'),
    });

    const result = await runFlow({
      runId: 'r3',
      orgId: 'o1',
      graph,
      events,
      resolver,
      priorOutputs: { body: { ran: 'body' } }, // interior node — must be ignored
    });

    expect(result.status).toBe('succeeded');
    // body ran once per item (2×) because it was NOT replayed.
    expect(calls.filter((c) => c === 'body')).toHaveLength(2);
  });

  it('skips an already-completed loop node and does not re-iterate its body', async () => {
    const calls: string[] = [];
    const loopNode = node('loop', 'tail', {
      loop: { items: ['x', 'y'], maxIterations: 10, nodes: [node('body')] },
    });
    const graph: FlowGraph = { startNodeId: 'loop', nodes: [loopNode, node('tail')] };
    const events = new InMemoryEventStore();
    const resolver = makeResolver({
      loop: countingUnit(calls, 'loop'),
      body: countingUnit(calls, 'body'),
      tail: countingUnit(calls, 'tail'),
    });

    const result = await runFlow({
      runId: 'r4',
      orgId: 'o1',
      graph,
      events,
      resolver,
      priorOutputs: { loop: { count: 2, completed: true } }, // loop fully done last time
    });

    expect(result.status).toBe('succeeded');
    expect(calls).toEqual(['tail']); // loop skipped, body never re-ran, tail runs
  });

  it('re-enters a loop interrupted mid-iteration (prior output lacks the completion marker)', async () => {
    // The loop NODE persisted only its early unit output (no { completed: true })
    // because the run was aborted/killed before the loop finished. On resume it
    // must RE-ENTER runLoop, not be skipped — otherwise the remaining items are
    // silently lost and the run is wrongly reported succeeded.
    const calls: string[] = [];
    const loopNode = node('loop', 'tail', {
      loop: { items: ['x', 'y'], maxIterations: 10, nodes: [node('body')] },
    });
    const graph: FlowGraph = { startNodeId: 'loop', nodes: [loopNode, node('tail')] };
    const events = new InMemoryEventStore();
    const resolver = makeResolver({
      loop: countingUnit(calls, 'loop'),
      body: countingUnit(calls, 'body'),
      tail: countingUnit(calls, 'tail'),
    });

    const result = await runFlow({
      runId: 'r5',
      orgId: 'o1',
      graph,
      events,
      resolver,
      priorOutputs: { loop: {} }, // unit output only — loop did NOT finish
    });

    expect(result.status).toBe('succeeded');
    // The loop re-ran fully: body once per item, then tail downstream.
    expect(calls.filter((c) => c === 'body')).toHaveLength(2);
    expect(calls).toContain('tail');
    // The durable completion summary is now persisted so a FUTURE resume can
    // correctly skip the finished loop.
    const summary = events
      .snapshot()
      .find(
        (e) => e.type === 'step.completed' && (e.payload as { loopSummary?: boolean }).loopSummary,
      );
    expect(summary?.nodeId).toBe('loop');
    expect((summary?.payload as { output: { completed: boolean } }).output.completed).toBe(true);
  });

  it("re-executes a unit declaring replayMode: 're-execute' even with a prior output", async () => {
    const calls: string[] = [];
    const graph: FlowGraph = { startNodeId: 'now', nodes: [node('now', 'next'), node('next')] };
    const events = new InMemoryEventStore();
    const reExecUnit: ExecutableUnit = {
      ...countingUnit(calls, 'now'),
      replayMode: 're-execute',
    };
    const resolver = makeResolver({ now: reExecUnit, next: countingUnit(calls, 'next') });

    const result = await runFlow({
      runId: 'r6',
      orgId: 'o1',
      graph,
      events,
      resolver,
      // 'now' completed before, but it must run again because it observes live state.
      priorOutputs: { now: { ran: 'now' }, next: { ran: 'next' } },
    });

    expect(result.status).toBe('succeeded');
    expect(calls).toContain('now'); // re-executed despite prior output
    expect(calls).not.toContain('next'); // 'next' is reuse (default) → still skipped
  });
});

describe('abort on shutdown', () => {
  it('returns "aborted" (not failed) and records no terminal run.failed', async () => {
    const graph: FlowGraph = { startNodeId: 'a', nodes: [node('a', 'b'), node('b')] };
    const events = new InMemoryEventStore();
    const resolver = makeResolver({ a: countingUnit([], 'a'), b: countingUnit([], 'b') });
    const ac = new AbortController();
    ac.abort(); // worker already draining before the first step

    const result = await runFlow({
      runId: 'r5',
      orgId: 'o1',
      graph,
      events,
      resolver,
      abortSignal: ac.signal,
    });

    expect(result.status).toBe('aborted');
    expect(result.errorCode).toBe('engine.aborted');
    const types = events.snapshot().map((e) => e.type);
    expect(types).not.toContain('run.failed');
    expect(types).not.toContain('run.completed');
  });
});

describe('run deadline', () => {
  it('ends in terminal failed (not aborted) when the wall-clock deadline is exceeded', async () => {
    // First step blocks past the tiny deadline; the deadline aborts it and the
    // run must end FAILED (engine.run_deadline_exceeded), not `aborted` — an
    // aborted run would re-queue and just blow the same deadline again.
    const graph: FlowGraph = { startNodeId: 'slow', nodes: [node('slow', 'after'), node('after')] };
    const events = new InMemoryEventStore();
    const resolver = makeResolver({
      slow: {
        packKey: 'test',
        packVersion: '0.1.0',
        unitKey: 'slow',
        unitVersion: 1,
        inputs: z.any(),
        outputs: z.any(),
        run: () => new Promise(() => {}), // never resolves on its own
      },
      after: countingUnit([], 'after'),
    });

    const result = await runFlow({
      runId: 'r6',
      orgId: 'o1',
      graph,
      events,
      resolver,
      runDeadlineMs: 20,
    });

    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('engine.run_deadline_exceeded');
    const types = events.snapshot().map((e) => e.type);
    expect(types).toContain('run.failed');
    expect(types).not.toContain('run.completed');
  });
});
