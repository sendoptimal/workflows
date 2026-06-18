import { describe, expect, it, vi } from 'vitest';
import {
  processTriggerJob,
  type PollEnqueuer,
  type RunEnqueuer,
  type TriggerRecord,
  type TriggerStore,
} from '../index.js';

const baseTrigger: TriggerRecord = {
  id: '11111111-1111-1111-1111-111111111111',
  orgId: '22222222-2222-2222-2222-222222222222',
  projectId: '55555555-5555-5555-5555-555555555555',
  flowId: '33333333-3333-3333-3333-333333333333',
  env: 'live',
  status: 'active',
  type: 'schedule',
  cronExpression: '*/5 * * * *',
  timezone: 'UTC',
  pollIntervalSec: null,
};

const validGraph = {
  startNodeId: 'a',
  nodes: [
    {
      id: 'a',
      packKey: 'noop',
      packVersion: '1.0.0',
      unitKey: 'noop',
      inputs: {},
    },
  ],
};

function makeStore(over: Partial<TriggerStore> = {}): TriggerStore {
  return {
    listTimeBasedTriggers: () => Promise.resolve([]),
    loadTrigger: () => Promise.resolve(baseTrigger),
    resolveDeployment: () =>
      Promise.resolve({ flowVersionId: '44444444-4444-4444-4444-444444444444', graph: validGraph }),
    ...over,
  };
}

function makePolls(): PollEnqueuer & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    add(name, data, opts) {
      calls.push({ name, data, opts });
      return Promise.resolve(undefined);
    },
  };
}

function makeRuns(): RunEnqueuer & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    add(name, data, opts) {
      calls.push({ name, data, opts });
      return Promise.resolve(undefined);
    },
  };
}

describe('processTriggerJob', () => {
  it('returns "missing" when the trigger is gone', async () => {
    const out = await processTriggerJob(
      { triggerId: 'x', kind: 'schedule' },
      {
        store: makeStore({ loadTrigger: () => Promise.resolve(null) }),
        runs: makeRuns(),
        polls: makePolls(),
      },
    );
    expect(out.kind).toBe('missing');
  });

  it('returns "paused" when status != active', async () => {
    const out = await processTriggerJob(
      { triggerId: 'x', kind: 'schedule' },
      {
        store: makeStore({
          loadTrigger: () => Promise.resolve({ ...baseTrigger, status: 'paused' }),
        }),
        runs: makeRuns(),
        polls: makePolls(),
      },
    );
    expect(out.kind).toBe('paused');
  });

  it('dispatches to poll queue without enqueueing a run', async () => {
    const runs = makeRuns();
    const polls = makePolls();
    const out = await processTriggerJob(
      { triggerId: 'x', kind: 'polling' },
      { store: makeStore(), runs, polls },
    );
    expect(out.kind).toBe('poll_dispatched');
    expect(runs.calls).toHaveLength(0);
    expect(polls.calls).toHaveLength(1);
  });

  it('returns "no-deployment" when env has no active deployment', async () => {
    const out = await processTriggerJob(
      { triggerId: 'x', kind: 'schedule' },
      {
        store: makeStore({ resolveDeployment: () => Promise.resolve(null) }),
        runs: makeRuns(),
        polls: makePolls(),
      },
    );
    expect(out.kind).toBe('no-deployment');
  });

  it('returns "bad-graph" when the stored graph fails to parse', async () => {
    const out = await processTriggerJob(
      { triggerId: 'x', kind: 'schedule' },
      {
        store: makeStore({
          resolveDeployment: () =>
            Promise.resolve({ flowVersionId: 'v', graph: { not: 'a graph' } }),
        }),
        runs: makeRuns(),
        polls: makePolls(),
      },
    );
    expect(out.kind).toBe('bad-graph');
  });

  it('enqueues a run with deterministic jobId on success', async () => {
    const runs = makeRuns();
    const out = await processTriggerJob(
      { triggerId: 'x', kind: 'schedule' },
      { store: makeStore(), runs, polls: makePolls(), runId: () => 'run-fixed' },
    );
    expect(out.kind).toBe('enqueued');
    expect(runs.calls).toHaveLength(1);
    const call = runs.calls[0] as {
      name: string;
      data: {
        runId: string;
        mode: string;
        projectId: string;
        flowVersionId: string;
        triggerId: string;
        env: string;
      };
      opts: { jobId: string };
    };
    expect(call.name).toBe('run.execute');
    expect(call.data.runId).toBe('run-fixed');
    expect(call.data.mode).toBe('live');
    expect(call.opts.jobId).toBe('run-fixed');
    // Run context required for DB persistence must be on the enqueued payload —
    // without these the run worker has no tenant to persist its events under.
    expect(call.data.projectId).toBe(baseTrigger.projectId);
    expect(call.data.flowVersionId).toBe('44444444-4444-4444-4444-444444444444');
    expect(call.data.triggerId).toBe(baseTrigger.id);
    expect(call.data.env).toBe('live');
  });

  it('falls back to a generated runId when no runId fn is supplied', async () => {
    const runs = makeRuns();
    const out = await processTriggerJob(
      { triggerId: 'x', kind: 'schedule' },
      { store: makeStore(), runs, polls: makePolls() },
    );
    expect(out.kind).toBe('enqueued');
    expect((runs.calls[0] as { data: { runId: string } }).data.runId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('passes triggerInput as null (schedule triggers carry no payload)', async () => {
    const runs = makeRuns();
    await processTriggerJob(
      { triggerId: 'x', kind: 'schedule' },
      { store: makeStore(), runs, polls: makePolls(), runId: () => 'r' },
    );
    expect((runs.calls[0] as { data: { triggerInput: unknown } }).data.triggerInput).toBeNull();
  });

  it('does not call resolveDeployment for polling triggers', async () => {
    const resolveDeployment = vi.fn(() => Promise.resolve(null));
    await processTriggerJob(
      { triggerId: 'x', kind: 'polling' },
      { store: makeStore({ resolveDeployment }), runs: makeRuns(), polls: makePolls() },
    );
    expect(resolveDeployment).not.toHaveBeenCalled();
  });
});
