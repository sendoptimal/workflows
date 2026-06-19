/**
 * Triggers role — boots the scheduler sync + the BullMQ worker that fans
 * `ncb.triggers` jobs back into `ncb.runs`. I/O-light and steady; runs as
 * its own process so a spike in flow executions can't starve scheduling.
 *
 * Owns NO unit registry or engine state. Safe to run as a small replica
 * count (often 1–2 — BullMQ's JobScheduler is dedup-safe across instances).
 */
import type { Worker } from 'bullmq';
import { mountTriggerWorker, syncSchedulers, type TriggerStore } from '../triggers/index.js';
import { prismaTriggerStore } from '../triggers/prisma-store.js';
import type { RedisConnection } from '../lib/redis-connection.js';

export interface StartTriggersRoleOptions {
  connection: RedisConnection;
  /** Override the store (defaults to the Prisma-backed reader). */
  store?: TriggerStore;
  /** When false, skip the boot-time scheduler upsert. Defaults true. */
  enableScheduler?: boolean;
  /** Logger seam — defaults to `console.warn`. */
  log?: (msg: string) => void;
}

export interface TriggersRoleHandle {
  readonly worker: Worker;
  close(): Promise<void>;
}

export async function startTriggersRole(
  opts: StartTriggersRoleOptions,
): Promise<TriggersRoleHandle> {
  const log =
    opts.log ??
    ((m): void => {
      console.warn(m);
    });
  const store = opts.store ?? prismaTriggerStore();
  if (opts.enableScheduler !== false) {
    try {
      const summary = await syncSchedulers({ connection: opts.connection, store });
      log(
        `[worker:triggers] scheduler synced: ${String(summary.scheduledCount)} cron, ${String(summary.pollingCount)} polling`,
      );
    } catch (err) {
      log(`[worker:triggers] scheduler sync failed (continuing): ${String(err)}`);
    }
  }
  const handle = mountTriggerWorker({ connection: opts.connection, store });
  log(`[worker:triggers] trigger worker mounted on queue "${handle.worker.name}"`);
  return {
    worker: handle.worker,
    close: () => handle.close(),
  };
}
