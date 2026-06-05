/**
 * Trigger queue + scheduler.
 *
 * Architecture: time-based triggers (`schedule`, `polling`) live on
 * `ncb.triggers` rather than directly on `ncb.runs`. BullMQ's `JobScheduler`
 * de-duplicates repeatable jobs across worker instances via Redis, so a
 * dedicated leader process is not required.
 *
 * Schedule triggers: enqueue a `RunJobData` onto `ncb.runs` directly.
 * Polling triggers: enqueue a `PollJobData` onto `ncb.polls`. The dedicated
 *   poller role (role=poller) consumes `ncb.polls`, calls `trigger.poll()`,
 *   deduplicates, and fans out to `ncb.runs` per new item.
 */
import { randomUUID } from 'node:crypto';
import { Queue, Worker, type ConnectionOptions, type Processor } from 'bullmq';
import {
  RUN_QUEUE_NAME,
  type RunJobData,
} from '@ncb/engine/bullmq';
import { FlowGraphSchema } from '@ncb/engine';
import { POLL_QUEUE_NAME, type PollJobData } from './poll-processor.js';

export const TRIGGER_QUEUE_NAME = 'ncb.triggers';

export interface TriggerJobData {
  triggerId: string;
  kind: 'schedule' | 'polling';
}

export interface TriggerRecord {
  id: string;
  orgId: string;
  flowId: string;
  env: 'test' | 'live';
  status: 'active' | 'paused' | 'error';
  type: 'webhook' | 'schedule' | 'polling' | 'manual';
  cronExpression: string | null;
  timezone: string | null;
  pollIntervalSec: number | null;
  /** Set for polling triggers — which pack's trigger is this */
  packKey?: string | null;
  packVersion?: string | null;
  unitKey?: string | null;
  /** Optional: linked OAuth connection */
  connectionId?: string | null;
}

export interface DeploymentRecord {
  flowVersionId: string;
  graph: unknown;
}

/**
 * Minimal surface the scheduler needs from `@ncb/db`. Tests pass a stub; the
 * real worker passes thin wrappers around `getPrismaClient()`.
 */
export interface TriggerStore {
  listTimeBasedTriggers(): Promise<TriggerRecord[]>;
  loadTrigger(triggerId: string): Promise<TriggerRecord | null>;
  resolveDeployment(flowId: string, env: 'test' | 'live'): Promise<DeploymentRecord | null>;
}

export function createTriggerQueue(connection: ConnectionOptions): Queue<TriggerJobData> {
  return new Queue<TriggerJobData>(TRIGGER_QUEUE_NAME, { connection });
}

export interface MountSchedulerOpts {
  connection: ConnectionOptions;
  store: TriggerStore;
  /** Test seam — defaults to console.warn. */
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

/**
 * Reads time-based triggers from the store and registers (or updates) a
 * BullMQ `JobScheduler` entry per trigger. Idempotent — safe to call on
 * every boot.
 */
export async function syncSchedulers(opts: MountSchedulerOpts): Promise<{
  scheduledCount: number;
  pollingCount: number;
}> {
  const queue = createTriggerQueue(opts.connection);
  const log = opts.log ?? ((msg, meta) => console.warn(`[scheduler] ${msg}`, meta ?? {}));
  let scheduledCount = 0;
  let pollingCount = 0;
  try {
    const triggers = await opts.store.listTimeBasedTriggers();
    for (const t of triggers) {
      if (t.status !== 'active') continue;
      const data: TriggerJobData = { triggerId: t.id, kind: t.type === 'polling' ? 'polling' : 'schedule' };
      if (t.type === 'schedule' && t.cronExpression) {
        await queue.upsertJobScheduler(
          `trigger:${t.id}`,
          { pattern: t.cronExpression, tz: t.timezone ?? undefined },
          { name: 'trigger.fire', data },
        );
        scheduledCount += 1;
      } else if (t.type === 'polling' && t.pollIntervalSec && t.pollIntervalSec > 0) {
        await queue.upsertJobScheduler(
          `trigger:${t.id}`,
          { every: t.pollIntervalSec * 1000 },
          { name: 'trigger.fire', data },
        );
        pollingCount += 1;
      }
    }
    log(`synced ${String(scheduledCount)} schedule trigger(s), ${String(pollingCount)} polling trigger(s)`);
  } finally {
    await queue.close();
  }
  return { scheduledCount, pollingCount };
}

export interface MountTriggerWorkerOpts {
  connection: ConnectionOptions;
  store: TriggerStore;
  concurrency?: number;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

/** Test seam: the queue used to enqueue downstream runs. */
export interface RunEnqueuer {
  add(name: string, data: RunJobData, opts?: { jobId?: string }): Promise<unknown>;
}

/** Test seam: the queue used to dispatch poll jobs. */
export interface PollEnqueuer {
  add(name: string, data: PollJobData, opts?: { jobId?: string }): Promise<unknown>;
}

export type TriggerOutcome =
  | { kind: 'missing' }
  | { kind: 'paused' }
  | { kind: 'poll_dispatched'; triggerId: string }
  | { kind: 'no-deployment' }
  | { kind: 'bad-graph'; detail: string }
  | { kind: 'enqueued'; runId: string };

/**
 * Pure, dependency-injected processor body — used by the BullMQ Worker below
 * and by unit tests directly (no Redis required).
 */
export async function processTriggerJob(
  data: TriggerJobData,
  deps: { store: TriggerStore; runs: RunEnqueuer; polls: PollEnqueuer; runId?: () => string },
): Promise<TriggerOutcome> {
  const t = await deps.store.loadTrigger(data.triggerId);
  if (!t) return { kind: 'missing' };
  if (t.status !== 'active') return { kind: 'paused' };
  if (data.kind === 'polling') {
    // Dispatch to the dedicated poller queue. The poller role (role=poller)
    // owns the actual poll() execution, dedup, and run enqueueing.
    const pollData: PollJobData = {
      triggerId: t.id,
      packKey: t.packKey ?? '',
      triggerKey: t.unitKey ?? '',
    };
    await deps.polls.add('poll.execute', pollData, {
      jobId: `poll:${t.id}:${Date.now()}`,
    });
    return { kind: 'poll_dispatched', triggerId: t.id };
  }
  const dep = await deps.store.resolveDeployment(t.flowId, t.env);
  if (!dep) return { kind: 'no-deployment' };
  const parsed = FlowGraphSchema.safeParse(dep.graph);
  if (!parsed.success) return { kind: 'bad-graph', detail: parsed.error.message };
  const runId = deps.runId ? deps.runId() : randomUUID();
  const payload: RunJobData = {
    runId,
    orgId: t.orgId,
    graph: parsed.data,
    triggerInput: null,
    mode: t.env === 'live' ? 'live' : 'test',
  };
  await deps.runs.add('run.execute', payload, { jobId: runId });
  return { kind: 'enqueued', runId };
}

/**
 * Drains `ncb.triggers`. For schedule triggers, enqueues a `RunJobData` onto
 * `ncb.runs`. For polling triggers, enqueues a `PollJobData` onto `ncb.polls`.
 */
export function mountTriggerWorker(opts: MountTriggerWorkerOpts): Worker<TriggerJobData> {
  const log = opts.log ?? ((msg, meta) => console.warn(`[trigger-worker] ${msg}`, meta ?? {}));
  const runQueue = new Queue<RunJobData>(RUN_QUEUE_NAME, { connection: opts.connection });
  const pollQueue = new Queue<PollJobData>(POLL_QUEUE_NAME, { connection: opts.connection });

  const processor: Processor<TriggerJobData> = async (job) => {
    const outcome = await processTriggerJob(job.data, {
      store: opts.store,
      runs: runQueue,
      polls: pollQueue,
    });
    log(`outcome=${outcome.kind}`, { triggerId: job.data.triggerId });
  };

  const worker = new Worker<TriggerJobData>(TRIGGER_QUEUE_NAME, processor, {
    connection: opts.connection,
    concurrency: opts.concurrency ?? 4,
  });
  worker.on('closing', () => {
    void runQueue.close();
    void pollQueue.close();
  });
  return worker;
}
