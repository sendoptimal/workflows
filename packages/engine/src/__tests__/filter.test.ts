import { describe, it, expect, beforeEach } from 'vitest';
import { z } from 'zod';
import { InMemoryEventStore } from '../event-store.js';
import type { ExecutableUnit, UnitResolver } from '../executor.js';
import type { FlowGraph, FlowNode, Filter } from '../graph.js';
import { runFlow } from '../walker.js';
import { evaluateFilter } from '../branch-eval.js';
import { fold } from '../fold.js';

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

// --- evaluateFilter unit tests (generic: any field from any upstream step) ---

describe('evaluateFilter', () => {
  it('no condition groups → passes everything (never blocks)', () => {
    expect(evaluateFilter({ conditionGroups: [] }, {})).toBe(true);
  });

  it('matches on an upstream step output (AND within a group)', () => {
    const filter: Filter = {
      conditionGroups: [
        {
          id: 'g1',
          conditions: [
            { value: '{{ steps.t.output.status }}', operator: 'equals', compareTo: 'active' },
            { value: '{{ steps.t.output.amount }}', operator: 'greater_than', compareTo: '100' },
          ],
        },
      ],
    };
    expect(evaluateFilter(filter, { t: { status: 'active', amount: 500 } })).toBe(true);
    expect(evaluateFilter(filter, { t: { status: 'active', amount: 50 } })).toBe(false);
    expect(evaluateFilter(filter, { t: { status: 'churned', amount: 500 } })).toBe(false);
  });

  it('OR between groups', () => {
    const filter: Filter = {
      conditionGroups: [
        {
          id: 'g1',
          conditions: [
            { value: '{{ steps.t.output.plan }}', operator: 'equals', compareTo: 'pro' },
          ],
        },
        { id: 'g2', conditions: [{ value: '{{ steps.t.output.vip }}', operator: 'is_true' }] },
      ],
    };
    expect(evaluateFilter(filter, { t: { plan: 'free', vip: true } })).toBe(true);
    expect(evaluateFilter(filter, { t: { plan: 'free', vip: false } })).toBe(false);
  });

  it('an incomplete condition row never becomes a catch-all', () => {
    const filter: Filter = {
      conditionGroups: [
        { id: 'g1', conditions: [{ value: '', operator: 'equals', compareTo: '' }] },
      ],
    };
    expect(evaluateFilter(filter, { t: { anything: 1 } })).toBe(false);
  });
});

// --- Walker integration: filter halts the run cleanly ---

describe('runFlow — filter (only continue if…)', () => {
  const trail: string[] = [];
  const units = {
    trigger: makeUnit({
      unitKey: 'trigger',
      run: () => {
        trail.push('trigger');
        return { ok: true };
      },
    }),
    gate: makeUnit({
      unitKey: 'gate',
      run: () => {
        trail.push('gate');
        return {};
      },
    }),
    action: makeUnit({
      unitKey: 'action',
      run: () => {
        trail.push('action');
        return { sent: true };
      },
    }),
  };
  beforeEach(() => {
    trail.length = 0;
  });

  // A linear flow: trigger(n1) → filter step(n2) → action(n3).
  function graphWithFilter(filter: Filter): FlowGraph {
    return {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'trigger',
          inputs: {},
          next: 'n2',
        },
        {
          id: 'n2',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'gate',
          inputs: {},
          next: 'n3',
          filter,
        },
        { id: 'n3', packKey: 'test', packVersion: '0.1.0', unitKey: 'action', inputs: {} },
      ],
    };
  }

  it('passes → the filter node runs and the run completes', async () => {
    const filter: Filter = {
      conditionGroups: [
        { id: 'g1', conditions: [{ value: '{{ steps.n1.output.ok }}', operator: 'is_true' }] },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-pass',
      orgId: 'o1',
      graph: graphWithFilter(filter),
      events,
      resolver: makeResolver(units),
    });

    expect(result.status).toBe('succeeded');
    expect(trail).toEqual(['trigger', 'gate', 'action']);
  });

  it('fails → run stops cleanly (filtered), gate + downstream never run', async () => {
    const filter: Filter = {
      conditionGroups: [
        { id: 'g1', conditions: [{ value: '{{ steps.n1.output.ok }}', operator: 'is_false' }] },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-stop',
      orgId: 'o1',
      graph: graphWithFilter(filter),
      events,
      resolver: makeResolver(units),
    });

    expect(result.status).toBe('filtered');
    expect(result.filteredNodeId).toBe('n2');
    expect(result.errorCode).toBeNull();
    // The filter node's own unit never executes, nor anything after it.
    expect(trail).toEqual(['trigger']);

    const evs = await events.list('r-stop');
    const types = evs.map((e) => e.type);
    expect(types).toContain('run.filtered');
    expect(types).not.toContain('run.completed');
    expect(types).not.toContain('run.failed');
    // Filtered is NOT an error: no step.failed for the gate.
    expect(types).not.toContain('step.failed');
  });

  it('fold projects a filtered run as status "filtered" without error fields', async () => {
    const filter: Filter = {
      conditionGroups: [
        { id: 'g1', conditions: [{ value: '{{ steps.n1.output.ok }}', operator: 'is_false' }] },
      ],
    };
    const events = new InMemoryEventStore();
    await runFlow({
      runId: 'r-fold',
      orgId: 'o1',
      graph: graphWithFilter(filter),
      events,
      resolver: makeResolver(units),
    });

    const projection = fold(await events.list('r-fold'));
    expect(projection.run.status).toBe('filtered');
    expect(projection.run.errorCode).toBeNull();
    expect(projection.run.finishedAt).not.toBeNull();
  });

  it('empty filter never blocks', async () => {
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-empty',
      orgId: 'o1',
      graph: graphWithFilter({ conditionGroups: [] }),
      events,
      resolver: makeResolver(units),
    });
    expect(result.status).toBe('succeeded');
    expect(trail).toEqual(['trigger', 'gate', 'action']);
  });

  it('a filter inside a branch sub-chain halts the whole run', async () => {
    const filter: Filter = {
      conditionGroups: [
        { id: 'g1', conditions: [{ value: '{{ steps.n1.output.ok }}', operator: 'is_false' }] },
      ],
    };
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'trigger',
          inputs: {},
          next: 'n-after',
          branches: {
            executionType: 'first_match',
            paths: [
              {
                id: 'b1',
                name: 'Path',
                conditions: [],
                nodes: [
                  {
                    id: 'n-gate',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'gate',
                    inputs: {},
                    filter,
                  },
                ],
              },
            ],
          },
        },
        { id: 'n-after', packKey: 'test', packVersion: '0.1.0', unitKey: 'action', inputs: {} },
      ],
    };
    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-branch-filter',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });

    expect(result.status).toBe('filtered');
    expect(result.filteredNodeId).toBe('n-gate');
    // The convergence node after the branch must NOT run — the whole run stopped.
    expect(trail).toEqual(['trigger']);
  });
});
