import { describe, it, expect } from 'vitest';
import { executeStep, type ExecutableUnit, type UnitResolver } from '../executor.js';
import { buildRunContext } from '../context.js';
import { InMemoryEventStore } from '../event-store.js';
import type { FlowNode } from '../graph.js';

function makeCapturingUnit(capture: (idempotencyKey: string) => void): ExecutableUnit {
  return {
    packKey: 'p',
    packVersion: '1.0.0',
    unitKey: 'u',
    unitVersion: 1,
    inputs: { safeParse: (v) => ({ success: true, data: v }) },
    outputs: { safeParse: (v) => ({ success: true, data: v }) },
    run: (ctx) => {
      capture((ctx as { idempotencyKey: string }).idempotencyKey);
      return Promise.resolve({ ok: true });
    },
  };
}

const node: FlowNode = { id: 'n1', packKey: 'p', packVersion: '1.0.0', unitKey: 'u', inputs: {} };

describe('idempotency key stability', () => {
  it('is identical across retry attempts of the same step', async () => {
    const keys: string[] = [];
    const resolver: UnitResolver = { resolve: () => makeCapturingUnit((k) => keys.push(k)) };
    const base = {
      orgId: 'o',
      node,
      resolvedInput: {},
      mode: 'live' as const,
      events: new InMemoryEventStore(),
      resolver,
      abortSignal: new AbortController().signal,
    };
    await executeStep({ ...base, runId: 'run-1', attempt: 1 });
    await executeStep({ ...base, runId: 'run-1', attempt: 2 });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('differs across distinct nodes in the same run', async () => {
    const keys: string[] = [];
    const resolver: UnitResolver = { resolve: () => makeCapturingUnit((k) => keys.push(k)) };
    const events = new InMemoryEventStore();
    const sig = new AbortController().signal;
    await executeStep({
      runId: 'run-1',
      orgId: 'o',
      node,
      resolvedInput: {},
      attempt: 1,
      mode: 'live',
      events,
      resolver,
      abortSignal: sig,
    });
    await executeStep({
      runId: 'run-1',
      orgId: 'o',
      node: { ...node, id: 'n2' },
      resolvedInput: {},
      attempt: 1,
      mode: 'live',
      events,
      resolver,
      abortSignal: sig,
    });
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe('SSRF egress policy (ctx.fetch)', () => {
  const ctx = buildRunContext({
    runId: 'r',
    stepId: 's',
    nodeId: 'n',
    attempt: 1,
    mode: 'live',
    inputs: {},
    abortSignal: new AbortController().signal,
  });

  it('blocks a private IPv4 literal', async () => {
    await expect(ctx.fetch('http://10.0.0.1/')).rejects.toThrow(/private|loopback/i);
  });
  it('blocks the cloud metadata IP', async () => {
    await expect(ctx.fetch('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(
      /private|loopback/i,
    );
  });
  it('blocks loopback', async () => {
    await expect(ctx.fetch('http://127.0.0.1:9/')).rejects.toThrow(/private|loopback/i);
  });
  it('blocks non-http(s) protocols', async () => {
    await expect(ctx.fetch('file:///etc/passwd')).rejects.toThrow(/protocol/i);
  });
});
