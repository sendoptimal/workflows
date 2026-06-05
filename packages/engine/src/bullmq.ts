/**
 * BullMQ adapter — wraps `runFlow` in a Worker that consumes `run.execute`
 * jobs from a Redis-backed queue.
 *
 * Imported as `@ncb/engine/bullmq` so consumers that only need pure engine
 * primitives (e.g. unit tests, contract tests) don't pull BullMQ in.
 */

import { Worker, Queue, type ConnectionOptions, type Processor } from 'bullmq';
import type { KvStore } from '@ncb/sdk';
import { runFlow, type RunFlowArgs, type ConnectionLoader } from './walker.js';
import type { EventStore } from './event-store.js';
import type { UnitResolver } from './executor.js';
import type { FlowGraph } from './graph.js';

export const RUN_QUEUE_NAME = 'ncb.runs';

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
  events: EventStore;
  resolver: UnitResolver;
  /** Loads decrypted connection credentials by id. Required for OAuth/credential-based steps. */
  connectionLoader?: ConnectionLoader;
  /** Builds a flow-scoped KV store for a job. Absent → units get a no-op store. */
  createKv?: (scope: KvScope) => KvStore;
  /** BullMQ concurrency per worker process. */
  concurrency?: number;
  /** Test seam. */
  buildArgs?: (data: RunJobData) => Partial<RunFlowArgs>;
}

export function createRunQueue(connection: ConnectionOptions): Queue<RunJobData> {
  return new Queue<RunJobData>(RUN_QUEUE_NAME, { connection });
}

export function mountRunWorker(opts: MountRunWorkerOpts): Worker<RunJobData> {
  const processor: Processor<RunJobData> = async (job) => {
    const extra = opts.buildArgs?.(job.data) ?? {};
    const kv = opts.createKv?.({
      orgId: job.data.orgId,
      flowId: job.data.flowId,
      runId: job.data.runId,
    });
    const result = await runFlow({
      runId: job.data.runId,
      orgId: job.data.orgId,
      graph: job.data.graph,
      triggerInput: job.data.triggerInput,
      mode: job.data.mode ?? 'live',
      events: opts.events,
      resolver: opts.resolver,
      connectionLoader: opts.connectionLoader,
      kv,
      ...extra,
    });
    if (result.status === 'failed') {
      const detail = result.errorMessage ? ` — ${result.errorMessage}` : '';
      throw new Error(`run ${job.data.runId} failed at node ${result.failedNodeId ?? '<unknown>'}: ${result.errorCode ?? 'unknown'}${detail}`);
    }
    return result;
  };
  return new Worker<RunJobData>(RUN_QUEUE_NAME, processor, {
    connection: opts.connection,
    concurrency: opts.concurrency ?? 8,
  });
}
