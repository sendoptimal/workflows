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
  type RunJobData,
  type ScheduleProducer,
} from '@ncb/engine/bullmq';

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

function parseRedisOptions(url: string): {
  host: string;
  port: number;
  password?: string;
  username?: string;
  db: number;
  maxRetriesPerRequest: null;
  tls?: Record<string, never>;
} {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 6379,
    password: u.password || undefined,
    username: u.username || undefined,
    db: u.pathname && u.pathname !== '/' ? Number(u.pathname.slice(1)) : 0,
    maxRetriesPerRequest: null,
    // `rediss://` → connect over TLS (Upstash requires it).
    ...(u.protocol === 'rediss:' ? { tls: {} } : {}),
  };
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

  const redisOptions = parseRedisOptions(redisUrl);
  const queue = createRunQueue(redisOptions);
  const schedules: ScheduleProducer = createScheduleProducer(redisOptions);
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
      await queue.add('run.execute', data, { jobId });
      return { runId, jobId, enqueued: true };
    },
    upsertSchedule: (triggerId, cronExpression, timezone) =>
      schedules.upsertCron(triggerId, cronExpression, timezone),
    removeSchedule: (triggerId) => schedules.removeSchedule(triggerId),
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
