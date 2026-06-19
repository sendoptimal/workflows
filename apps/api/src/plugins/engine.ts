/**
 * Engine producer plugin — exposes `app.engine.enqueueRun(...)` so route
 * handlers can fire a flow run without depending on BullMQ directly.
 *
 * When `REDIS_URL` is unset (test/CI without Redis), this falls back to a
 * no-op producer that records enqueues in-memory and logs a warning. The
 * worker process is the only place that actually drains the queue.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import type { FlowGraph } from '@ncb/engine';
import {
  createRunQueue,
  createScheduleProducer,
  parseRedisUrl,
  RUN_JOB_NAME,
  type RunJobData,
  type ScheduleProducer,
} from '@ncb/engine/bullmq';

/**
 * Hard ceiling for any single enqueue/schedule call. The API runs on Lambda
 * behind API Gateway (29s hard timeout); a frozen→thawed container can hold a
 * half-open Redis socket, and without a bound a command would block until the
 * Gateway times out the whole request. We fail fast well under that so the
 * route returns a clean 5xx and the caller retries — the idempotent jobId means
 * a retry is a no-op, never a duplicate run.
 */
const ENQUEUE_TIMEOUT_MS = Number(process.env.NCB_ENQUEUE_TIMEOUT_MS ?? 10_000);

/** Reject `p` if it doesn't settle within `ms`, so the HTTP path can't hang. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${String(ms)}ms`));
    }, ms);
    timer.unref?.();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export interface EnqueueRunInput {
  orgId: string;
  projectId: string;
  flowId: string;
  flowVersionId: string;
  env: 'test' | 'live';
  graph: FlowGraph;
  triggerInput?: unknown;
  triggerId?: string | null;
  /** Idempotency token from inbound webhook; BullMQ uses it as job id. */
  idempotencyKey?: string;
}

export interface EnqueueRunResult {
  runId: string;
  jobId: string | null;
  enqueued: boolean;
}

export interface EngineProducer {
  readonly enabled: boolean;
  enqueueRun(input: EnqueueRunInput): Promise<EnqueueRunResult>;
  /**
   * Register/update a flow's cron schedule with the worker's scheduler so it
   * starts firing immediately on publish (no worker reboot). No-op when Redis
   * is disabled — the worker reconciles all schedules on its next boot anyway.
   */
  upsertSchedule(triggerId: string, cronExpression: string, timezone?: string): Promise<void>;
  /** Remove a flow's cron schedule so it stops firing (on undeploy / change). */
  removeSchedule(triggerId: string): Promise<void>;
  close(): Promise<void>;
}

declare module 'fastify' {
  interface FastifyInstance {
    engine: EngineProducer;
  }
}

const enginePluginImpl: FastifyPluginAsync = (app: FastifyInstance) => {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    app.log.warn('[engine] REDIS_URL not set — engine producer is a no-op');
    const noop: EngineProducer = {
      enabled: false,
      enqueueRun: (input) => {
        const runId = randomUUID();
        app.log.warn({ runId, flowId: input.flowId, env: input.env }, '[engine] noop enqueue');
        return Promise.resolve({ runId, jobId: null, enqueued: false });
      },
      upsertSchedule: () => Promise.resolve(),
      removeSchedule: () => Promise.resolve(),
      close: () => Promise.resolve(),
    };
    app.decorate('engine', noop);
    return Promise.resolve();
  }

  // Producer-only connection tuning. `parseRedisUrl` is shared with the worker,
  // whose BullMQ blocking commands (BRPOPLPUSH) must NEVER carry a
  // commandTimeout — so we layer it here, on the producer connection only. A
  // dead socket then rejects a command quickly instead of hanging; the
  // withTimeout wrapper is the outer backstop for the connect phase too.
  const producerOptions = {
    ...parseRedisUrl(redisUrl),
    commandTimeout: Number(process.env.NCB_REDIS_COMMAND_TIMEOUT_MS ?? 8_000),
  };
  const queue = createRunQueue(producerOptions);
  const schedules: ScheduleProducer = createScheduleProducer(producerOptions);
  const real: EngineProducer = {
    enabled: true,
    async enqueueRun(input) {
      const runId = randomUUID();
      const data: RunJobData = {
        runId,
        orgId: input.orgId,
        projectId: input.projectId,
        flowId: input.flowId,
        flowVersionId: input.flowVersionId,
        triggerId: input.triggerId,
        env: input.env,
        graph: input.graph,
        triggerInput: input.triggerInput,
        mode: input.env === 'test' ? 'test' : 'live',
      };
      // BullMQ uses jobId for dedupe — repeated enqueues with the same id are no-ops.
      const jobId = input.idempotencyKey ?? runId;
      await withTimeout(queue.add(RUN_JOB_NAME, data, { jobId }), ENQUEUE_TIMEOUT_MS, 'enqueueRun');
      return { runId, jobId, enqueued: true };
    },
    upsertSchedule: (triggerId, cronExpression, timezone) =>
      withTimeout(
        schedules.upsertCron(triggerId, cronExpression, timezone),
        ENQUEUE_TIMEOUT_MS,
        'upsertSchedule',
      ),
    removeSchedule: (triggerId) =>
      withTimeout(schedules.removeSchedule(triggerId), ENQUEUE_TIMEOUT_MS, 'removeSchedule'),
    close: async () => {
      await queue.close();
      await schedules.close();
    },
  };
  app.decorate('engine', real);
  app.addHook('onClose', () => real.close());
  return Promise.resolve();
};

export const enginePlugin: FastifyPluginAsync = fp(enginePluginImpl, { name: 'ncb-engine' });
