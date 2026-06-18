import { describe, it, expect, beforeEach } from 'vitest';
import { z } from 'zod';
import { InMemoryEventStore } from '../event-store.js';
import type { ExecutableUnit, UnitResolver } from '../executor.js';
import type { FlowGraph, FlowNode } from '../graph.js';
import { runFlow } from '../walker.js';
import { evaluateCondition, evaluateBranchPath, selectMatchingPaths } from '../branch-eval.js';
import type { BranchCondition, BranchPath } from '../graph.js';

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

// --- Branch condition evaluator unit tests ---

describe('evaluateCondition', () => {
  it('equals', () => {
    const cond: BranchCondition = { value: 'hello', operator: 'equals', compareTo: 'hello' };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('not_equals', () => {
    const cond: BranchCondition = { value: 'a', operator: 'not_equals', compareTo: 'b' };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('greater_than', () => {
    const cond: BranchCondition = { value: 10, operator: 'greater_than', compareTo: 5 };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('less_than', () => {
    const cond: BranchCondition = { value: 3, operator: 'less_than', compareTo: 5 };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('contains string', () => {
    const cond: BranchCondition = {
      value: 'hello world',
      operator: 'contains',
      compareTo: 'world',
    };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('not_contains', () => {
    const cond: BranchCondition = { value: 'hello', operator: 'not_contains', compareTo: 'xyz' };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('is_empty for null', () => {
    const cond: BranchCondition = { value: null, operator: 'is_empty' };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('is_not_empty for string', () => {
    const cond: BranchCondition = { value: 'hi', operator: 'is_not_empty' };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('is_true', () => {
    const cond: BranchCondition = { value: true, operator: 'is_true' };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('is_false', () => {
    const cond: BranchCondition = { value: false, operator: 'is_false' };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('resolves expressions in value', () => {
    const cond: BranchCondition = {
      value: '{{ steps.n1.output.status }}',
      operator: 'equals',
      compareTo: 'ok',
    };
    expect(evaluateCondition(cond, { n1: { status: 'ok' } })).toBe(true);
  });

  it('resolves expressions in compareTo', () => {
    const cond: BranchCondition = {
      value: 'ok',
      operator: 'equals',
      compareTo: '{{ steps.n1.output.status }}',
    };
    expect(evaluateCondition(cond, { n1: { status: 'ok' } })).toBe(true);
  });

  // --- Type-coercion robustness ---

  it('equals coerces numeric output against a typed string', () => {
    // Upstream number 5 vs builder-typed "5" — must match.
    const cond: BranchCondition = {
      value: '{{ steps.n1.output.count }}',
      operator: 'equals',
      compareTo: '5',
    };
    expect(evaluateCondition(cond, { n1: { count: 5 } })).toBe(true);
  });

  it('equals keeps plain strings case-sensitive', () => {
    expect(evaluateCondition({ value: 'Gold', operator: 'equals', compareTo: 'gold' }, {})).toBe(
      false,
    );
  });

  it('equals coerces boolean against typed "true"', () => {
    const cond: BranchCondition = {
      value: '{{ steps.n1.output.active }}',
      operator: 'equals',
      compareTo: 'true',
    };
    expect(evaluateCondition(cond, { n1: { active: true } })).toBe(true);
  });

  it('greater_than with a typed string threshold', () => {
    const cond: BranchCondition = {
      value: '{{ steps.n1.output.amount }}',
      operator: 'greater_than',
      compareTo: '10000',
    };
    expect(evaluateCondition(cond, { n1: { amount: 15000 } })).toBe(true);
  });

  it('numeric comparison with non-numeric operand never matches', () => {
    // Number('') === 0 used to make this true — it must be false now.
    expect(evaluateCondition({ value: '', operator: 'greater_than', compareTo: '5' }, {})).toBe(
      false,
    );
    expect(evaluateCondition({ value: 'abc', operator: 'less_than', compareTo: '5' }, {})).toBe(
      false,
    );
  });

  it('contains coerces a numeric value to string', () => {
    expect(evaluateCondition({ value: 12345, operator: 'contains', compareTo: '234' }, {})).toBe(
      true,
    );
  });

  it('contains works on arrays', () => {
    const cond: BranchCondition = {
      value: '{{ steps.n1.output.tags }}',
      operator: 'contains',
      compareTo: 'vip',
    };
    expect(evaluateCondition(cond, { n1: { tags: ['new', 'vip'] } })).toBe(true);
  });

  it('one_of matches against a comma list (case-insensitive)', () => {
    const cond: BranchCondition = {
      value: 'GMAIL.com',
      operator: 'one_of',
      compareTo: 'gmail.com, yahoo.com',
    };
    expect(evaluateCondition(cond, {})).toBe(true);
  });

  it('is_empty true for empty object and array', () => {
    expect(evaluateCondition({ value: {}, operator: 'is_empty' }, {})).toBe(true);
    expect(evaluateCondition({ value: [], operator: 'is_empty' }, {})).toBe(true);
  });

  it('matches_regex (bare pattern and /pattern/flags)', () => {
    expect(
      evaluateCondition(
        { value: 'order #42', operator: 'matches_regex', compareTo: String.raw`#\d+` },
        {},
      ),
    ).toBe(true);
    expect(
      evaluateCondition({ value: 'ACME', operator: 'matches_regex', compareTo: '/acme/i' }, {}),
    ).toBe(true);
    expect(
      evaluateCondition(
        { value: 'nope', operator: 'matches_regex', compareTo: String.raw`#\d+` },
        {},
      ),
    ).toBe(false);
  });

  it('matches_regex coerces non-string values to string', () => {
    expect(
      evaluateCondition(
        { value: 12345, operator: 'matches_regex', compareTo: String.raw`^\d+$` },
        {},
      ),
    ).toBe(true);
  });

  it('not_matches_regex; invalid pattern is treated as "does not match"', () => {
    expect(
      evaluateCondition(
        { value: 'abc', operator: 'not_matches_regex', compareTo: String.raw`\d+` },
        {},
      ),
    ).toBe(true);
    expect(
      evaluateCondition({ value: 'abc', operator: 'not_matches_regex', compareTo: '(' }, {}),
    ).toBe(true);
  });
});

describe('evaluateBranchPath', () => {
  it('empty conditions = fallback (always true)', () => {
    const path: BranchPath = { id: 'b1', name: 'Fallback', conditions: [], nodes: [] };
    expect(evaluateBranchPath(path, {})).toBe(true);
  });

  it('all conditions must match (AND)', () => {
    const path: BranchPath = {
      id: 'b1',
      name: 'Both',
      conditions: [
        { value: 10, operator: 'greater_than', compareTo: 5 },
        { value: 'yes', operator: 'equals', compareTo: 'yes' },
      ],
      nodes: [],
    };
    expect(evaluateBranchPath(path, {})).toBe(true);
  });

  it('fails if one condition is false', () => {
    const path: BranchPath = {
      id: 'b1',
      name: 'Mixed',
      conditions: [
        { value: 10, operator: 'greater_than', compareTo: 5 },
        { value: 'no', operator: 'equals', compareTo: 'yes' },
      ],
      nodes: [],
    };
    expect(evaluateBranchPath(path, {})).toBe(false);
  });

  // --- conditionGroups (OR of ANDs) ---

  it('conditionGroups: OR between groups, AND within', () => {
    const path: BranchPath = {
      id: 'b1',
      name: 'Grouped',
      conditions: [],
      conditionGroups: [
        {
          id: 'g1',
          conditions: [
            { value: '{{ steps.n1.output.tier }}', operator: 'equals', compareTo: 'gold' },
            { value: '{{ steps.n1.output.amount }}', operator: 'greater_than', compareTo: '100' },
          ],
        },
        { id: 'g2', conditions: [{ value: '{{ steps.n1.output.vip }}', operator: 'is_true' }] },
      ],
      nodes: [],
    };
    // g1 fails (amount 50 ≤ 100) but g2 matches (vip true) → path matches.
    expect(evaluateBranchPath(path, { n1: { tier: 'gold', amount: 50, vip: true } })).toBe(true);
    // Neither group matches.
    expect(evaluateBranchPath(path, { n1: { tier: 'gold', amount: 50, vip: false } })).toBe(false);
  });

  // --- Incomplete-condition gating ---

  it('a blank condition row does NOT match everything', () => {
    // The editor seeds every new path with this exact placeholder.
    const path: BranchPath = {
      id: 'b1',
      name: 'Half-built',
      conditions: [],
      conditionGroups: [
        { id: 'g1', conditions: [{ value: '', operator: 'equals', compareTo: '' }] },
      ],
      nodes: [],
    };
    expect(evaluateBranchPath(path, { n1: { anything: 1 } })).toBe(false);
  });

  it('an incomplete row blocks its AND group until filled in', () => {
    const path: BranchPath = {
      id: 'b1',
      name: 'Partial',
      conditions: [],
      conditionGroups: [
        {
          id: 'g1',
          conditions: [
            { value: '{{ steps.n1.output.tier }}', operator: 'equals', compareTo: 'gold' }, // true
            { value: '', operator: 'equals', compareTo: '' }, // not configured
          ],
        },
      ],
      nodes: [],
    };
    expect(evaluateBranchPath(path, { n1: { tier: 'gold' } })).toBe(false);
  });

  it('a path with zero condition rows is still a fallback', () => {
    const path: BranchPath = {
      id: 'b1',
      name: 'Fallback',
      conditions: [],
      conditionGroups: [],
      nodes: [],
    };
    expect(evaluateBranchPath(path, {})).toBe(true);
  });

  it('is_empty needs a field reference — blank left operand is dormant', () => {
    const path: BranchPath = {
      id: 'b1',
      name: 'EmptyCheck',
      conditions: [],
      conditionGroups: [{ id: 'g1', conditions: [{ value: '', operator: 'is_empty' }] }],
      nodes: [],
    };
    expect(evaluateBranchPath(path, {})).toBe(false);
  });
});

describe('selectMatchingPaths', () => {
  const pathA: BranchPath = {
    id: 'a',
    name: 'A',
    conditions: [{ value: 'x', operator: 'equals', compareTo: 'x' }],
    nodes: [],
  };
  const pathB: BranchPath = {
    id: 'b',
    name: 'B',
    conditions: [{ value: 'y', operator: 'equals', compareTo: 'y' }],
    nodes: [],
  };
  const pathC: BranchPath = {
    id: 'c',
    name: 'C',
    conditions: [{ value: 'x', operator: 'equals', compareTo: 'z' }], // false
    nodes: [],
  };
  const fallback: BranchPath = { id: 'fb', name: 'Fallback', conditions: [], nodes: [] };

  it('first_match returns only first matching', () => {
    const result = selectMatchingPaths([pathA, pathB, fallback], 'first_match', {});
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('a');
  });

  it('all_match returns all matching', () => {
    const result = selectMatchingPaths([pathA, pathB, pathC, fallback], 'all_match', {});
    expect(result.map((p) => p.id)).toEqual(['a', 'b', 'fb']);
  });

  it('fallback fires when nothing else matches in first_match', () => {
    const result = selectMatchingPaths([pathC, fallback], 'first_match', {});
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('fb');
  });
});

// --- Walker branching integration tests ---

describe('runFlow — branching (router)', () => {
  const trail: string[] = [];

  const units = {
    start: makeUnit({
      unitKey: 'start',
      run: () => {
        trail.push('start');
        return { source: 'marketing', amount: 15000 };
      },
    }),
    hubspot: makeUnit({
      unitKey: 'hubspot',
      run: () => {
        trail.push('hubspot');
        return { ok: true };
      },
    }),
    pipedrive: makeUnit({
      unitKey: 'pipedrive',
      run: () => {
        trail.push('pipedrive');
        return { ok: true };
      },
    }),
    slack: makeUnit({
      unitKey: 'slack',
      run: () => {
        trail.push('slack');
        return { ok: true };
      },
    }),
    done: makeUnit({
      unitKey: 'done',
      run: () => {
        trail.push('done');
        return {};
      },
    }),
  };

  beforeEach(() => {
    trail.length = 0;
  });

  it('first_match — executes only first matching branch, then continues', async () => {
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'start',
          inputs: {},
          next: 'n2',
        },
        {
          id: 'n2',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'start', // router node — unit runs first, then branches evaluated
          inputs: {},
          next: 'n-done',
          branches: {
            executionType: 'first_match',
            paths: [
              {
                id: 'b-hub',
                name: 'HubSpot',
                conditions: [
                  {
                    value: '{{ steps.n1.output.source }}',
                    operator: 'equals',
                    compareTo: 'marketing',
                  },
                ],
                nodes: [
                  {
                    id: 'n-hub',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'hubspot',
                    inputs: {},
                  },
                ],
              },
              {
                id: 'b-pipe',
                name: 'Pipedrive',
                conditions: [
                  {
                    value: '{{ steps.n1.output.amount }}',
                    operator: 'greater_than',
                    compareTo: 10000,
                  },
                ],
                nodes: [
                  {
                    id: 'n-pipe',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'pipedrive',
                    inputs: {},
                  },
                ],
              },
            ],
          },
        },
        {
          id: 'n-done',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'done',
          inputs: {},
        },
      ],
    };

    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-branch1',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });

    expect(result.status).toBe('succeeded');
    // Only hubspot runs (first match), pipedrive skipped, done continues after
    expect(trail).toEqual(['start', 'start', 'hubspot', 'done']);
  });

  it('all_match — executes all matching branches', async () => {
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'start',
          inputs: {},
          next: 'n2',
        },
        {
          id: 'n2',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'start',
          inputs: {},
          next: 'n-done',
          branches: {
            executionType: 'all_match',
            paths: [
              {
                id: 'b-hub',
                name: 'HubSpot',
                conditions: [
                  {
                    value: '{{ steps.n1.output.source }}',
                    operator: 'equals',
                    compareTo: 'marketing',
                  },
                ],
                nodes: [
                  {
                    id: 'n-hub',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'hubspot',
                    inputs: {},
                  },
                ],
              },
              {
                id: 'b-pipe',
                name: 'Pipedrive',
                conditions: [
                  {
                    value: '{{ steps.n1.output.amount }}',
                    operator: 'greater_than',
                    compareTo: 10000,
                  },
                ],
                nodes: [
                  {
                    id: 'n-pipe',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'pipedrive',
                    inputs: {},
                  },
                ],
              },
              {
                id: 'b-slack',
                name: 'Slack fallback',
                conditions: [], // always matches
                nodes: [
                  {
                    id: 'n-slack',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'slack',
                    inputs: {},
                  },
                ],
              },
            ],
          },
        },
        {
          id: 'n-done',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'done',
          inputs: {},
        },
      ],
    };

    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-branch2',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });

    expect(result.status).toBe('succeeded');
    // All three branches fire (hub=marketing, pipe=15000>10000, slack=fallback)
    expect(trail).toEqual(['start', 'start', 'hubspot', 'pipedrive', 'slack', 'done']);
  });

  it('no matching branch — skips all and continues to next', async () => {
    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'start',
          inputs: {},
          branches: {
            executionType: 'first_match',
            paths: [
              {
                id: 'b-never',
                name: 'Never',
                conditions: [{ value: 'a', operator: 'equals', compareTo: 'b' }],
                nodes: [
                  {
                    id: 'n-hub',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'hubspot',
                    inputs: {},
                  },
                ],
              },
            ],
          },
          next: 'n-done',
        },
        {
          id: 'n-done',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'done',
          inputs: {},
        },
      ],
    };

    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-branch3',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver(units),
    });

    expect(result.status).toBe('succeeded');
    expect(trail).toEqual(['start', 'done']);
  });

  it('branch sub-chain failure stops the entire flow', async () => {
    const failing = makeUnit({
      unitKey: 'fail',
      run: () => {
        throw new Error('boom');
      },
    });

    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'start',
          inputs: {},
          branches: {
            executionType: 'first_match',
            paths: [
              {
                id: 'b1',
                name: 'Fail path',
                conditions: [], // fallback
                nodes: [
                  {
                    id: 'n-fail',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'fail',
                    inputs: {},
                  },
                ],
              },
            ],
          },
          next: 'n-done',
        },
        {
          id: 'n-done',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'done',
          inputs: {},
        },
      ],
    };

    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-branch-fail',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver({ ...units, fail: failing }),
    });

    expect(result.status).toBe('failed');
    expect(result.failedNodeId).toBe('n-fail');
    // done never ran
    expect(trail).toEqual(['start']);
  });

  it('branch nodes can reference parent step outputs', async () => {
    const echo = makeUnit({
      unitKey: 'echo',
      run: ({ inputs }) => inputs,
    });

    const graph: FlowGraph = {
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          packKey: 'test',
          packVersion: '0.1.0',
          unitKey: 'start',
          inputs: {},
          branches: {
            executionType: 'first_match',
            paths: [
              {
                id: 'b1',
                name: 'Echo',
                conditions: [],
                nodes: [
                  {
                    id: 'n-echo',
                    packKey: 'test',
                    packVersion: '0.1.0',
                    unitKey: 'echo',
                    inputs: { msg: '{{ steps.n1.output.source }}' },
                  },
                ],
              },
            ],
          },
        },
      ],
    };

    const events = new InMemoryEventStore();
    const result = await runFlow({
      runId: 'r-branch-expr',
      orgId: 'o1',
      graph,
      events,
      resolver: makeResolver({ ...units, echo }),
    });

    expect(result.status).toBe('succeeded');
  });
});
