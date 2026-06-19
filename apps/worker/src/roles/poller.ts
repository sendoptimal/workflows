/**
 * Poller role — dedicated worker that consumes `ncb.polls` jobs.
 *
 * Separation of concerns:
 *   `triggers` role  — schedules BullMQ repeating jobs, dispatches poll jobs
 *   `poller` role    — this file. Actually calls trigger.poll(), deduplicates,
 *                      enqueues runs. Has the unit registry + connection loader.
 *
 * Scale independently from the runs worker (poll frequency ≠ run throughput).
 * A single replica is fine for most workloads; BullMQ ensures at-most-once
 * execution when replicas > 1 via job locking.
 */
import { Worker, type Processor } from 'bullmq';
import { getPrismaClient } from '@ncb/db';
import { createRunQueue, FANOUT_WORKER_OPTS } from '@ncb/engine/bullmq';
import type { Worker as BullWorker } from 'bullmq';
import { bootRegistry } from '../registry/index.js';
import { createConnectionLoader, type ConnectionLoaderConfig } from '../lib/connection-loader.js';
import type { RedisConnection } from '../lib/redis-connection.js';
import { POLL_QUEUE_NAME, processPollJob, type PollJobData } from '../triggers/poll-processor.js';
import type { SafeFetch } from '@ncb/sdk';

export interface StartPollerRoleOptions {
  connection: RedisConnection;
  concurrency?: number;
  log?: (msg: string) => void;
}

export interface PollerRoleHandle {
  readonly worker: BullWorker;
  close(): Promise<void>;
}

export async function startPollerRole(opts: StartPollerRoleOptions): Promise<PollerRoleHandle> {
  const log =
    opts.log ??
    ((m: string): void => {
      console.warn(m);
    });

  // Boot registry to get poll() functions
  const { registry, discovered } = await bootRegistry();
  log(
    `[worker:poller] registry boot: ${String(discovered.length)} pack(s), ` +
      `${String(registry.listPollingTriggers().length)} polling trigger(s)`,
  );

  // Build OAuth provider config for token refresh during polling
  const oauthProviders: ConnectionLoaderConfig['oauthProviders'] = new Map();
  for (const { packKey, provider } of registry.listOAuthProviders()) {
    const slug = packKey.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const clientId = process.env[`NCB_OAUTH_${slug}__CLIENT_ID`];
    const clientSecret = process.env[`NCB_OAUTH_${slug}__CLIENT_SECRET`];
    if (clientId && clientSecret) {
      oauthProviders.set(packKey, {
        tokenUrl: provider.tokenUrl,
        clientId,
        clientSecret,
        tokenAuthMethod: provider.tokenAuthMethod ?? 'client_secret_post',
      });
    }
  }

  const connectionLoader = createConnectionLoader({ oauthProviders });
  const db = getPrismaClient();
  // Shared factory → poll-fired runs inherit retry + bounded-retention defaults.
  const runQueue = createRunQueue(opts.connection);

  // Build a basic SafeFetch for poll contexts (same as engine's basicSafeFetch)
  const buildFetch = (): SafeFetch => {
    return async (url, fetchOpts) => {
      const controller = new AbortController();
      const timeoutMs = fetchOpts?.timeoutMs ?? 30_000;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const signal = fetchOpts?.signal
        ? AbortSignal.any([fetchOpts.signal, controller.signal])
        : controller.signal;
      try {
        const res = await globalThis.fetch(url, {
          method: fetchOpts?.method ?? 'GET',
          headers: fetchOpts?.headers,
          body: fetchOpts?.body as never,
          signal,
        });
        clearTimeout(timer);
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          headers[k] = v;
        });
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        return {
          status: res.status,
          headers,
          text: () => Promise.resolve(new TextDecoder().decode(bytes)),
          json: <T>() => Promise.resolve(JSON.parse(new TextDecoder().decode(bytes)) as T),
          bytes: () => Promise.resolve(bytes),
        };
      } catch (err) {
        clearTimeout(timer);
        throw err;
      }
    };
  };

  const { prismaTriggerStore } = await import('../triggers/prisma-store.js');
  const store = prismaTriggerStore();

  const processor: Processor<PollJobData> = async (job) => {
    const outcome = await processPollJob(job.data, {
      store,
      registry,
      connectionLoader,
      runs: runQueue,
      db,
      buildFetch,
      log: (msg, meta) => log(`[worker:poller] ${msg} ${meta ? JSON.stringify(meta) : ''}`),
    });
    log(`[worker:poller] poll outcome=${outcome.kind} trigger=${job.data.triggerId}`);
  };

  const worker = new Worker<PollJobData>(POLL_QUEUE_NAME, processor, {
    connection: opts.connection,
    concurrency: opts.concurrency ?? 2,
    ...FANOUT_WORKER_OPTS,
  });

  worker.on('failed', (job, err) => {
    log(`[worker:poller] job failed trigger=${job?.data.triggerId ?? '?'}: ${String(err)}`);
  });
  worker.on('error', (err) => {
    log(`[worker:poller] worker error: ${String(err)}`);
  });

  log(`[worker:poller] poller worker mounted on queue "${POLL_QUEUE_NAME}"`);

  return {
    worker,
    close: async () => {
      // Drain in-flight polls first, THEN close the producer queue's ioredis
      // connection. Doing the queue close in a fire-and-forget `closing`
      // listener raced process.exit() and could yank the connection out from
      // under an in-flight `runQueue.add(...)`.
      await worker.close();
      await runQueue.close();
    },
  };
}
