import { describe, it, expect } from 'vitest';
import { fold } from '../fold.js';
import { InMemoryEventStore } from '../event-store.js';
import type { RunEvent } from '../events.js';

/**
 * Direct fold tests. Crafts hand-built event sequences and asserts the
 * projection shape. Walker-side fold equivalence is covered in walker.test.ts.
 */
describe('fold', () => {
  it('builds a succeeded run projection from a canonical event sequence', async () => {
    const s = new InMemoryEventStore();
    await s.append({
      runId: 'r1',
      orgId: 'o1',
      nodeId: null,
      attempt: null,
      type: 'run.started',
      payload: {},
    });
    await s.append({
      runId: 'r1',
      orgId: 'o1',
      nodeId: 'n1',
      attempt: 1,
      type: 'step.started',
      payload: {
        packKey: 'p',
        packVersion: '1.0.0',
        unitKey: 'u',
        unitVersion: 1,
        input: { x: 1 },
      },
    });
    await s.append({
      runId: 'r1',
      orgId: 'o1',
      nodeId: 'n1',
      attempt: 1,
      type: 'step.completed',
      payload: { output: { y: 2 }, durationMs: 5 },
    });
    await s.append({
      runId: 'r1',
      orgId: 'o1',
      nodeId: null,
      attempt: null,
      type: 'run.completed',
      payload: {},
    });

    const p = fold(await s.list('r1'));
    expect(p.run.status).toBe('succeeded');
    expect(p.run.taskCount).toBe(1);
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0]).toMatchObject({
      nodeId: 'n1',
      attempt: 1,
      status: 'succeeded',
      input: { x: 1 },
      output: { y: 2 },
      durationMs: 5,
    });
  });

  it('emits one StepProjection per (nodeId, attempt) including failed attempts', async () => {
    const s = new InMemoryEventStore();
    await s.append({
      runId: 'r1',
      orgId: 'o1',
      nodeId: null,
      attempt: null,
      type: 'run.started',
      payload: {},
    });
    for (const attempt of [1, 2]) {
      await s.append({
        runId: 'r1',
        orgId: 'o1',
        nodeId: 'n1',
        attempt,
        type: 'step.started',
        payload: { packKey: 'p', packVersion: '1.0.0', unitKey: 'u', unitVersion: 1, input: {} },
      });
      await s.append({
        runId: 'r1',
        orgId: 'o1',
        nodeId: 'n1',
        attempt,
        type: 'step.failed',
        payload: { errorCode: 'unit.boom', errorMessage: 'boom', durationMs: 1 },
      });
      if (attempt === 1) {
        await s.append({
          runId: 'r1',
          orgId: 'o1',
          nodeId: 'n1',
          attempt,
          type: 'step.retried',
          payload: { fromAttempt: 1, toAttempt: 2, errorCode: 'unit.boom' },
        });
      }
    }
    await s.append({
      runId: 'r1',
      orgId: 'o1',
      nodeId: null,
      attempt: null,
      type: 'run.failed',
      payload: { errorCode: 'unit.boom', errorMessage: 'boom' },
    });

    const p = fold(await s.list('r1'));
    expect(p.run.status).toBe('failed');
    expect(p.run.errorCode).toBe('unit.boom');
    expect(p.steps.map((s) => s.attempt)).toEqual([1, 2]);
    expect(p.steps.every((s) => s.status === 'failed')).toBe(true);
    expect(p.run.taskCount).toBe(0); // no completed steps
  });

  it('throws on empty event list', () => {
    expect(() => fold([] as RunEvent[])).toThrow();
  });
});
