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
import { Worker, type ConnectionOptions, type Processor } from 'bullmq';
import {
  TRIGGER_QUEUE_NAME,
  TRIGGER_JOB_NAME,
  RUN_JOB_NAME,
  triggerSchedulerId,
  createTriggerQueue,
  createRunQueue,
  FANOUT_WORKER_OPTS,
  type RunJobData,
  type TriggerJobData,
} from '@ncb/engine/bullmq';
import { FlowGraphSchema, type FlowGraph } from '@ncb/engine';
import { createPollQueue, POLL_JOB_NAME, type PollJobData } from './poll-processor.js';

// Re-export the single-sourced trigger queue primitives so existing importers
// (and tests) keep working after these moved to `@ncb/engine/bullmq`.
export { TRIGGER_QUEUE_NAME, createTriggerQueue, type TriggerJobData };

export interface TriggerRecord {
  id: string;
  orgId: string;
  projectId: string;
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

/** Resolve the full run-context fields from a trigger + its deployment. */
function buildRunJobData(args: {
  runId: string;
  trigger: TriggerRecord;
  dep: DeploymentRecord;
  graph: FlowGraph;
  triggerInput: unknown;
}): RunJobData {
  const { runId, trigger, dep, graph, triggerInput } = args;
  return {
    runId,
    orgId: trigger.orgId,
    // projectId/flowVersionId/triggerId/env let the run persist its event
    // history to the DB store instead of falling back to in-memory (which
    // silently drops run history for trigger- and poll-fired runs).
    projectId: trigger.projectId,
    flowId: trigger.flowId,
    flowVersionId: dep.flowVersionId,
    triggerId: trigger.id,
    env: trigger.env,
    graph,
    triggerInput,
    mode: trigger.env === 'live' ? 'live' : 'test',
  };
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

/**
 * Minimal slice of BullMQ's `Queue` that `syncSchedulers` needs. A real
 * `Queue<TriggerJobData>` satisfies this structurally; tests pass a fake so the
 * registration + prune logic can be exercised without Redis.
 */
export interface SchedulerQueue {
  upsertJobScheduler(
    id: string,
    repeat: { pattern?: string; tz?: string; every?: number },
    template: { name: string; data: TriggerJobData },
  ): Promise<unknown>;
  getJobSchedulers(
    start?: number,
    end?: number,
    asc?: boolean,
  ): Promise<{ key?: string; id?: string | null }[]>;
  removeJobScheduler(id: string): Promise<unknown>;
  close(): Promise<unknown>;
}

export interface MountSchedulerOpts {
  connection: ConnectionOptions;
  store: TriggerStore;
  /** Test seam — defaults to console.warn. */
  log?: (msg: string, meta?: Record<string, unknown>) => void;
  /** Test seam — defaults to the real BullMQ trigger queue. */
  createQueue?: () => SchedulerQueue;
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
  const queue: SchedulerQueue = opts.createQueue
    ? opts.createQueue()
    : createTriggerQueue(opts.connection);
  const log = opts.log ?? ((msg, meta) => console.warn(`[scheduler] ${msg}`, meta ?? {}));
  let scheduledCount = 0;
  let pollingCount = 0;
  let failedCount = 0;
  let prunedCount = 0;
  try {
    const triggers = await opts.store.listTimeBasedTriggers();
    // Ids we WANT to have a scheduler for after this sync — used to prune below.
    const wanted = new Set<string>();
    for (const t of triggers) {
      if (t.status !== 'active') continue;
      const data: TriggerJobData = {
        triggerId: t.id,
        kind: t.type === 'polling' ? 'polling' : 'schedule',
      };
      // Isolate each trigger: a single bad cron/timezone must not abort the
      // registration of every OTHER schedule. BullMQ throws synchronously on an
      // invalid pattern/tz, so we catch per-item and keep going.
      try {
        if (t.type === 'schedule' && t.cronExpression) {
          await queue.upsertJobScheduler(
            triggerSchedulerId(t.id),
            { pattern: t.cronExpression, tz: t.timezone ?? undefined },
            { name: TRIGGER_JOB_NAME, data },
          );
          wanted.add(triggerSchedulerId(t.id));
          scheduledCount += 1;
        } else if (t.type === 'polling' && t.pollIntervalSec && t.pollIntervalSec > 0) {
          await queue.upsertJobScheduler(
            triggerSchedulerId(t.id),
            { every: t.pollIntervalSec * 1000 },
            { name: TRIGGER_JOB_NAME, data },
          );
          wanted.add(triggerSchedulerId(t.id));
          pollingCount += 1;
        }
      } catch (err) {
        failedCount += 1;
        log(`failed to register trigger ${t.id} (skipped): ${String(err)}`, {
          triggerId: t.id,
          cron: t.cronExpression,
          tz: t.timezone,
        });
      }
    }

    // Prune orphaned schedulers: repeatable jobs whose trigger is gone, paused,
    // or no longer time-based. Without this, deleting/pausing a flow (or an API
    // that couldn't reach Redis to remove the schedule) leaves a job firing
    // forever. Best-effort — never let pruning abort the boot.
    try {
      const existing = await queue.getJobSchedulers(0, -1);
      for (const s of existing) {
        const id = s.key ?? s.id;
        if (typeof id === 'string' && id.startsWith('trigger:') && !wanted.has(id)) {
          await queue.removeJobScheduler(id);
          prunedCount += 1;
        }
      }
    } catch (err) {
      log(`scheduler prune failed (continuing): ${String(err)}`);
    }

    log(
      `synced ${String(scheduledCount)} schedule, ${String(pollingCount)} polling` +
        ` (${String(failedCount)} failed, ${String(prunedCount)} pruned)`,
    );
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
  deps: {
    store: TriggerStore;
    runs: RunEnqueuer;
    polls: PollEnqueuer;
    runId?: () => string;
    /**
     * Stable key identifying THIS trigger-job firing — the BullMQ job id, which
     * is preserved across a job's retries. Used to make the dispatched poll
     * jobId idempotent so a retried/stalled trigger job no-ops instead of
     * dispatching a second concurrent poll. Falls back to a fresh id (tests).
     */
    pollDispatchKey?: string;
  },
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
    // Idempotent jobId derived from the trigger-job firing: a retried or
    // reclaimed trigger job re-derives the SAME poll jobId, which BullMQ treats
    // as a no-op, instead of `Date.now()` minting a duplicate poll each retry.
    await deps.polls.add(POLL_JOB_NAME, pollData, {
      jobId: `poll:${t.id}:${deps.pollDispatchKey ?? randomUUID()}`,
    });
    return { kind: 'poll_dispatched', triggerId: t.id };
  }
  const dep = await deps.store.resolveDeployment(t.flowId, t.env);
  if (!dep) return { kind: 'no-deployment' };
  const parsed = FlowGraphSchema.safeParse(dep.graph);
  if (!parsed.success) return { kind: 'bad-graph', detail: parsed.error.message };
  const runId = deps.runId ? deps.runId() : randomUUID();
  const payload = buildRunJobData({
    runId,
    trigger: t,
    dep,
    graph: parsed.data,
    triggerInput: null,
  });
  await deps.runs.add(RUN_JOB_NAME, payload, { jobId: runId });
  return { kind: 'enqueued', runId };
}

/** Handle for a mounted trigger worker — `close()` drains then releases queues. */
export interface TriggerWorkerHandle {
  readonly worker: Worker<TriggerJobData>;
  close(): Promise<void>;
}

/**
 * Drains `ncb.triggers`. For schedule triggers, enqueues a `RunJobData` onto
 * `ncb.runs`. For polling triggers, enqueues a `PollJobData` onto `ncb.polls`.
 */
export function mountTriggerWorker(opts: MountTriggerWorkerOpts): TriggerWorkerHandle {
  const log = opts.log ?? ((msg, meta) => console.warn(`[trigger-worker] ${msg}`, meta ?? {}));
  // Use the shared factories so downstream run/poll jobs inherit retry +
  // bounded-retention defaults rather than the bare BullMQ behaviour.
  const runQueue = createRunQueue(opts.connection);
  const pollQueue = createPollQueue(opts.connection);

  const processor: Processor<TriggerJobData> = async (job) => {
    const outcome = await processTriggerJob(job.data, {
      store: opts.store,
      runs: runQueue,
      polls: pollQueue,
      // `job.id` is stable across this trigger job's retries, so a retried
      // polling dispatch is idempotent (see processTriggerJob).
      pollDispatchKey: job.id,
    });
    log(`outcome=${outcome.kind}`, { triggerId: job.data.triggerId });
  };

  const worker = new Worker<TriggerJobData>(TRIGGER_QUEUE_NAME, processor, {
    connection: opts.connection,
    concurrency: opts.concurrency ?? 4,
    ...FANOUT_WORKER_OPTS,
  });
  worker.on('failed', (job, err) => {
    log(`job failed trigger=${job?.data.triggerId ?? '?'}: ${String(err)}`);
  });
  worker.on('error', (err) => {
    log(`worker error: ${String(err)}`);
  });
  return {
    worker,
    close: async () => {
      // Drain in-flight trigger jobs first, then release the producer queues'
      // ioredis connections. Previously these closed in a fire-and-forget
      // `closing` listener that raced process.exit() on shutdown.
      await worker.close();
      await Promise.all([runQueue.close(), pollQueue.close()]);
    },
  };
}
