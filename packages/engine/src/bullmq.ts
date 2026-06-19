/**
 * BullMQ adapter — wraps `runFlow` in a Worker that consumes `run.execute`
 * jobs from a Redis-backed queue.
 *
 * Imported as `@ncb/engine/bullmq` so consumers that only need pure engine
 * primitives (e.g. unit tests, contract tests) don't pull BullMQ in.
 */

import { Worker, Queue, type ConnectionOptions, type JobsOptions, type Processor } from 'bullmq';
import type { KvStore } from '@ncb/sdk';
import { runFlow, type RunFlowArgs, type ConnectionLoader } from './walker.js';
import type { EventStore } from './event-store.js';
import type { UnitResolver } from './executor.js';
import type { FlowGraph } from './graph.js';

export const RUN_QUEUE_NAME = 'ncb.runs';
/**
 * Job name for run-execute jobs. The run worker consumes by queue name and is
 * name-agnostic, but every producer (API, scheduler, poller) MUST use this
 * single constant so future name-based routing/metrics can't silently miss
 * jobs whose producer drifted to a different literal.
 */
export const RUN_JOB_NAME = 'run.execute';

/**
 * Shape of a parsed Redis connection — a subset of ioredis/BullMQ
 * `ConnectionOptions` that we build by hand from a URL string.
 */
export interface RedisConnection {
  host: string;
  port: number;
  password: string | undefined;
  username: string | undefined;
  db: number;
  maxRetriesPerRequest: null;
  /** Set (to `{}`) for `rediss://` URLs so ioredis/BullMQ connect over TLS (Upstash requires it). */
  tls?: Record<string, never>;
}

/**
 * Parse a Redis URL into an ioredis/BullMQ connection-options object.
 *
 * BullMQ's `ConnectionOptions` doesn't accept a URL string, so we hand-parse.
 * `rediss://` enables TLS: ioredis turns TLS on whenever `tls` is present, and
 * an empty object uses the hostname for SNI — which is what Upstash needs.
 *
 * This is the single source of truth shared by the API producer and the worker.
 */
export function parseRedisUrl(redisUrl: string): RedisConnection {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    password: url.password || undefined,
    username: url.username || undefined,
    db: url.pathname && url.pathname !== '/' ? Number(url.pathname.slice(1)) : 0,
    maxRetriesPerRequest: null,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}

/**
 * Default job options for the run queue. These are the durability guarantees:
 *
 *  - `attempts` + exponential `backoff`: a job that throws (transient DB error,
 *    upstream 5xx, a crash that surfaces as an error) is retried with growing
 *    delay instead of being dropped into `failed` on the first failure.
 *  - `removeOnComplete`/`removeOnFail`: bound Redis memory. Without these every
 *    job is retained forever and Redis eventually OOMs (a "queue crash"). We
 *    keep completed jobs briefly and failures for a week so they can be
 *    inspected/replayed before they age out.
 *
 * Single-sourced so every producer (`createRunQueue`) inherits identical
 * semantics — a job added by the API, the scheduler, or the poller is retried
 * the same way.
 */
export const RUN_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 7 * 24 * 3_600 },
};

/** Default job options for the cheap fan-out queues (triggers, polls). */
export const TRIGGER_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 24 * 3_600 },
};

/**
 * Shared worker (consumer) options for the fan-out workers (trigger + poll).
 *
 * BullMQ's default `lockDuration` is 30s. The poll worker performs a
 * connection decrypt + `trigger.poll()` HTTP call (whose own fetch timeout is
 * 30s) + a per-item DB loop, so the default lock can lapse mid-poll: BullMQ
 * then declares the job "stalled" and a second replica reclaims and re-runs it
 * concurrently (duplicate poll, racing cursor writes). Give the lock generous
 * headroom over the fetch timeout. The lock auto-renews every `lockDuration/2`
 * while the event loop is responsive, so this only delays reclaim of a worker
 * that genuinely died — acceptable on these low-volume queues. Single-sourced
 * so the trigger and poll workers can't drift apart.
 */
export const FANOUT_WORKER_OPTS = {
  lockDuration: 90_000,
  stalledInterval: 30_000,
  maxStalledCount: 2,
} as const;

/**
 * Time-based triggers (`schedule`, `polling`) live on their own queue. BullMQ's
 * `JobScheduler` de-duplicates repeatable jobs across processes via Redis, so a
 * single dedicated leader is not required. Both the API (applies a schedule the
 * moment a flow is published) and the worker (reconciles every schedule on
 * boot) drive this queue — they MUST agree on the queue name, job name, and
 * scheduler id, so all three are single-sourced here.
 */
export const TRIGGER_QUEUE_NAME = 'ncb.triggers';
export const TRIGGER_JOB_NAME = 'trigger.fire';

/** Stable JobScheduler id for a trigger — `upsert` and `remove` key off this. */
export function triggerSchedulerId(triggerId: string): string {
  return `trigger:${triggerId}`;
}

export interface TriggerJobData {
  triggerId: string;
  kind: 'schedule' | 'polling';
}

/**
 * Producer for time-based trigger schedules. Lets the API register/remove a
 * cron schedule with the worker's BullMQ scheduler immediately on publish /
 * undeploy, instead of waiting for the next worker boot to reconcile.
 */
export interface ScheduleProducer {
  /** Register or update the cron schedule for a trigger (idempotent). */
  upsertCron(triggerId: string, pattern: string, tz?: string): Promise<void>;
  /** Remove a trigger's schedule so it stops firing. */
  removeSchedule(triggerId: string): Promise<void>;
  close(): Promise<void>;
}

export function createTriggerQueue(connection: ConnectionOptions): Queue<TriggerJobData> {
  return new Queue<TriggerJobData>(TRIGGER_QUEUE_NAME, {
    connection,
    defaultJobOptions: TRIGGER_JOB_OPTIONS,
  });
}

export function createScheduleProducer(connection: ConnectionOptions): ScheduleProducer {
  const queue = createTriggerQueue(connection);
  return {
    async upsertCron(triggerId, pattern, tz) {
      await queue.upsertJobScheduler(
        triggerSchedulerId(triggerId),
        { pattern, tz },
        { name: TRIGGER_JOB_NAME, data: { triggerId, kind: 'schedule' } },
      );
    },
    async removeSchedule(triggerId) {
      await queue.removeJobScheduler(triggerSchedulerId(triggerId));
    },
    close: () => queue.close(),
  };
}

/** Identifies the scope a flow-scoped KV store should namespace itself to. */
export interface KvScope {
  orgId: string;
  flowId?: string;
  runId: string;
}

export interface RunJobData {
  runId: string;
  orgId: string;
  projectId: string;
  /** Owning flow — used to scope the cross-run KV store. */
  flowId?: string;
  flowVersionId?: string;
  triggerId?: string | null;
  env?: 'live' | 'test';
  graph: FlowGraph;
  triggerInput?: unknown;
  mode?: 'live' | 'test';
}

export interface MountRunWorkerOpts {
  connection: ConnectionOptions;
  /**
   * Builds the event store for a specific job. Called once per job so the store
   * can be scoped to that run's tenant (org/project). There is intentionally no
   * static fallback store — every run must persist to durable storage, so this
   * factory throwing (e.g. missing projectId) fails the job loudly rather than
   * silently dropping its history.
   */
  createEvents: (data: RunJobData) => EventStore;
  resolver: UnitResolver;
  /** Loads decrypted connection credentials by id. Required for OAuth/credential-based steps. */
  connectionLoader?: ConnectionLoader;
  /** Builds a flow-scoped KV store for a job. Absent → units get a no-op store. */
  createKv?: (scope: KvScope) => KvStore;
  /** BullMQ concurrency per worker process. */
  concurrency?: number;
  /**
   * Loads outputs of steps that already completed in a prior attempt of this
   * run (keyed by nodeId), so the walker resumes instead of re-executing
   * already-succeeded side-effecting steps on a retry. Absent → no resume.
   */
  loadPriorOutputs?: (runId: string) => Promise<Record<string, unknown>>;
  /**
   * Aborted when the worker is shutting down. Threaded into every run so an
   * in-flight step is cancelled promptly on deploy/scale-in; the run returns
   * `aborted` and the job is re-queued to resume on another replica.
   */
  abortSignal?: AbortSignal;
  /**
   * Hard wall-clock ceiling for a single run. On breach the run ends in a
   * terminal `failed` (engine.run_deadline_exceeded) — recorded, NOT thrown, so
   * BullMQ does not retry a run that already blew its budget. Bounds the worker
   * slot so no run can pin it indefinitely. Absent → no deadline.
   */
  runDeadlineMs?: number;
  /** Test seam. */
  buildArgs?: (data: RunJobData) => Partial<RunFlowArgs>;
}

export function createRunQueue(connection: ConnectionOptions): Queue<RunJobData> {
  return new Queue<RunJobData>(RUN_QUEUE_NAME, {
    connection,
    defaultJobOptions: RUN_JOB_OPTIONS,
  });
}

export function mountRunWorker(opts: MountRunWorkerOpts): Worker<RunJobData> {
  const processor: Processor<RunJobData> = async (job) => {
    // Build the durable, tenant-scoped event store first. If this throws the
    // job fails before any unit runs — we never execute a run we can't record.
    const events = opts.createEvents(job.data);
    const extra = opts.buildArgs?.(job.data) ?? {};
    const kv = opts.createKv?.({
      orgId: job.data.orgId,
      flowId: job.data.flowId,
      runId: job.data.runId,
    });
    // Resume: load any steps that already succeeded in a prior attempt. A job is
    // only retried after a crash/stall/abort, so this is empty on the first run.
    const priorOutputs = opts.loadPriorOutputs
      ? await opts.loadPriorOutputs(job.data.runId)
      : undefined;
    const result = await runFlow({
      runId: job.data.runId,
      orgId: job.data.orgId,
      graph: job.data.graph,
      triggerInput: job.data.triggerInput,
      // `mode` drives execution; `env` is the DB-facing twin. Producers set both
      // in sync, but fall back to `env` so a producer that sets only `env` can't
      // silently run a 'test' job in 'live' mode (or vice versa).
      mode: job.data.mode ?? job.data.env ?? 'live',
      resolver: opts.resolver,
      connectionLoader: opts.connectionLoader,
      kv,
      priorOutputs,
      abortSignal: opts.abortSignal,
      runDeadlineMs: opts.runDeadlineMs,
      ...extra,
      // `events` is applied last so a test seam can never swap out the durable store.
      events,
    });
    // Aborted (worker draining): NOT a terminal outcome. Throw so BullMQ
    // re-queues the job; on the next attempt the resume path skips the steps
    // that already completed. (No run.failed was recorded for an abort.)
    if (result.status === 'aborted') {
      throw new Error(`run ${job.data.runId} aborted for shutdown — will resume on retry`);
    }
    // A recorded terminal result (`failed`/`filtered`) is a *business* outcome
    // the engine already persisted as a `run.failed`/`run.filtered` event — that
    // event store, not the BullMQ job state, is the source of truth for run
    // status. We deliberately do NOT throw here. Throwing would make BullMQ
    // re-run the WHOLE job (attempts: 5); because the engine has no cross-run
    // step memoization, that re-executes every already-succeeded upstream step,
    // re-firing non-idempotent side effects (send email, create charge) up to 5
    // times. Per-node transient retries are owned by the walker via
    // `node.retry`/unit defaults. Job-level retries stay reserved for genuine
    // *infrastructure* errors (event-store construction, an unexpected throw in
    // runFlow, Redis/DB blips) — those still propagate naturally because they
    // throw out of this processor before reaching here.
    if (result.status !== 'succeeded') {
      const detail = result.errorMessage ? ` — ${result.errorMessage}` : '';
      const at = result.failedNodeId ?? result.filteredNodeId ?? '<none>';
      console.warn(
        `[engine:runs] run ${job.data.runId} ended ${result.status} at node ${at}: ${result.errorCode ?? 'n/a'}${detail} (recorded; job not retried)`,
      );
    }
    return result;
  };
  const worker = new Worker<RunJobData>(RUN_QUEUE_NAME, processor, {
    connection: opts.connection,
    concurrency: opts.concurrency ?? 8,
    // A run can legitimately take longer than BullMQ's 30s default while it
    // waits on a slow unit. The worker auto-renews the lock every
    // lockDuration/2 as long as the event loop isn't blocked; give it headroom
    // so a slow-but-healthy run isn't declared "stalled". maxStalledCount=2
    // means a job whose worker truly died is reclaimed (and re-attempted) twice
    // before being failed, instead of the default single chance.
    lockDuration: 60_000,
    stalledInterval: 30_000,
    maxStalledCount: 2,
  });

  // Surface failures and lost locks. Without listeners these are silent — a job
  // can exhaust its retries or stall and nobody is told.
  worker.on('failed', (job, err) => {
    const attempts = job ? `${String(job.attemptsMade)}/${String(job.opts.attempts ?? 1)}` : '?';
    console.error(
      `[engine:runs] job ${job?.id ?? '?'} (run ${job?.data.runId ?? '?'}) failed attempt ${attempts}: ${String(err)}`,
    );
  });
  worker.on('stalled', (jobId) => {
    console.warn(`[engine:runs] job ${jobId} stalled (lock not renewed) — will be reclaimed`);
  });
  worker.on('error', (err) => {
    console.error(`[engine:runs] worker error: ${String(err)}`);
  });
  return worker;
}
