import { describe, expect, it, vi } from 'vitest';
import type { ConnectionOptions } from 'bullmq';
import { triggerSchedulerId } from '@ncb/engine/bullmq';
import {
  syncSchedulers,
  type SchedulerQueue,
  type TriggerRecord,
  type TriggerStore,
} from '../index.js';

function trig(over: Partial<TriggerRecord> & { id: string }): TriggerRecord {
  return {
    orgId: 'o',
    projectId: 'p',
    flowId: 'f',
    env: 'live',
    status: 'active',
    type: 'schedule',
    cronExpression: '*/5 * * * *',
    timezone: 'UTC',
    pollIntervalSec: null,
    ...over,
  };
}

function makeStore(triggers: TriggerRecord[]): TriggerStore {
  return {
    listTimeBasedTriggers: () => Promise.resolve(triggers),
    loadTrigger: () => Promise.resolve(null),
    resolveDeployment: () => Promise.resolve(null),
  };
}

interface FakeQueue extends SchedulerQueue {
  upserts: { id: string; repeat: { pattern?: string; tz?: string; every?: number } }[];
  removes: string[];
  closed: boolean;
}

function makeQueue(
  opts: {
    existing?: { key?: string; id?: string }[];
    failIds?: Set<string>;
  } = {},
): FakeQueue {
  const upserts: FakeQueue['upserts'] = [];
  const removes: string[] = [];
  const q: FakeQueue = {
    upserts,
    removes,
    closed: false,
    upsertJobScheduler: vi.fn(
      (id: string, repeat: { pattern?: string; tz?: string; every?: number }) => {
        if (opts.failIds?.has(id)) return Promise.reject(new Error('invalid cron/tz'));
        upserts.push({ id, repeat });
        return Promise.resolve(undefined);
      },
    ),
    getJobSchedulers: () => Promise.resolve(opts.existing ?? []),
    removeJobScheduler: (id: string) => {
      removes.push(id);
      return Promise.resolve(true);
    },
    close: () => {
      q.closed = true;
      return Promise.resolve(undefined);
    },
  };
  return q;
}

const CONN = {} as ConnectionOptions;

describe('syncSchedulers', () => {
  it('registers schedule (pattern+tz) and polling (every) triggers', async () => {
    const queue = makeQueue();
    const triggers = [
      trig({
        id: 's1',
        type: 'schedule',
        cronExpression: '0 9 * * 1-5',
        timezone: 'America/New_York',
      }),
      trig({ id: 'p1', type: 'polling', cronExpression: null, pollIntervalSec: 30 }),
    ];
    const res = await syncSchedulers({
      connection: CONN,
      store: makeStore(triggers),
      createQueue: () => queue,
      log: () => {},
    });

    expect(res).toEqual({ scheduledCount: 1, pollingCount: 1 });
    expect(queue.upserts).toEqual([
      { id: triggerSchedulerId('s1'), repeat: { pattern: '0 9 * * 1-5', tz: 'America/New_York' } },
      { id: triggerSchedulerId('p1'), repeat: { every: 30_000 } },
    ]);
    expect(queue.closed).toBe(true);
  });

  it('skips inactive triggers and ones missing their schedule config', async () => {
    const queue = makeQueue();
    const triggers = [
      trig({ id: 'paused', status: 'paused' }),
      trig({ id: 'error', status: 'error' }),
      trig({ id: 'no-cron', type: 'schedule', cronExpression: null }),
      trig({ id: 'no-interval', type: 'polling', cronExpression: null, pollIntervalSec: 0 }),
    ];
    const res = await syncSchedulers({
      connection: CONN,
      store: makeStore(triggers),
      createQueue: () => queue,
      log: () => {},
    });

    expect(res).toEqual({ scheduledCount: 0, pollingCount: 0 });
    expect(queue.upserts).toHaveLength(0);
  });

  it('isolates a failing trigger so the rest still register', async () => {
    const queue = makeQueue({ failIds: new Set([triggerSchedulerId('bad')]) });
    const triggers = [
      trig({ id: 'good1' }),
      trig({ id: 'bad', cronExpression: 'not a cron' }),
      trig({ id: 'good2' }),
    ];
    const logs: string[] = [];
    const res = await syncSchedulers({
      connection: CONN,
      store: makeStore(triggers),
      createQueue: () => queue,
      log: (m) => logs.push(m),
    });

    // Both good ones registered despite the bad one throwing.
    expect(res.scheduledCount).toBe(2);
    expect(queue.upserts.map((u) => u.id)).toEqual([
      triggerSchedulerId('good1'),
      triggerSchedulerId('good2'),
    ]);
    expect(logs.some((l) => l.includes('failed to register trigger bad'))).toBe(true);
  });

  it('prunes orphaned trigger schedulers and leaves others alone', async () => {
    const queue = makeQueue({
      existing: [
        { key: triggerSchedulerId('alive') }, // backed by an active trigger → keep
        { key: triggerSchedulerId('orphan') }, // no trigger → prune
        { key: 'some-other-repeatable' }, // not ours → leave alone
      ],
    });
    const res = await syncSchedulers({
      connection: CONN,
      store: makeStore([trig({ id: 'alive' })]),
      createQueue: () => queue,
      log: () => {},
    });

    expect(res.scheduledCount).toBe(1);
    expect(queue.removes).toEqual([triggerSchedulerId('orphan')]);
  });

  it('closes the queue even when listing throws', async () => {
    const queue = makeQueue();
    const store: TriggerStore = {
      ...makeStore([]),
      listTimeBasedTriggers: () => Promise.reject(new Error('db down')),
    };
    await expect(
      syncSchedulers({ connection: CONN, store, createQueue: () => queue, log: () => {} }),
    ).rejects.toThrow('db down');
    expect(queue.closed).toBe(true);
  });
});
