/**
 * Worker entry point. Dispatches to one or more roles based on
 * `NCB_WORKER_ROLE` (`runs` | `triggers` | `all`, default `all`).
 *
 * In production these are deployed as separate processes/replicas — runs
 * scale with execution volume, triggers stay small. `all` is the dev
 * convenience that keeps a single `pnpm dev` watching everything.
 */
import { disconnectPrisma } from '@ncb/db';
import { assertRequiredEnv, WORKER_REQUIRED_ENV } from '@ncb/shared';
import { parseRedisUrl } from './lib/redis-connection.js';
import { parseWorkerRole, roleNeedsKeepAlive } from './lib/worker-role.js';
import { resolveRunTiming, checkRunTimingInvariant } from './lib/run-timing.js';
import { startRunsRole } from './roles/runs.js';
import { startTriggersRole } from './roles/triggers.js';
import { startPollerRole } from './roles/poller.js';
import { startRefresherRole } from './roles/refresher.js';
import { startReaperRole } from './roles/reaper.js';
import { bootRegistry } from './registry/index.js';

interface Closeable {
  close(): Promise<void>;
}

async function main(): Promise<void> {
  const role = parseWorkerRole(process.env.NCB_WORKER_ROLE);
  // Fail loudly in production if critical config is missing, rather than
  // silently mounting a worker that can't do anything.
  const missing = assertRequiredEnv(WORKER_REQUIRED_ENV, { service: 'worker' });
  for (const m of missing) console.warn(`[worker] missing env: ${m}`);
  // Warn if the run-deadline / reaper-stuck ordering invariant is misconfigured.
  const timingWarning = checkRunTimingInvariant(resolveRunTiming());
  if (timingWarning) console.warn(`[worker] timing config: ${timingWarning}`);
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    console.warn(`[worker] REDIS_URL not set — role "${role}" cannot mount; exiting.`);
    return;
  }
  const connection = parseRedisUrl(redisUrl);
  const handles: Closeable[] = [];

  if (role === 'runs' || role === 'all') {
    handles.push(await startRunsRole({ connection }));
  }
  if (role === 'triggers' || role === 'all') {
    if (process.env.NCB_ENABLE_SCHEDULER === 'false') {
      console.warn('[worker] NCB_ENABLE_SCHEDULER=false — triggers role disabled');
    } else {
      handles.push(await startTriggersRole({ connection }));
    }
  }
  if (role === 'poller' || role === 'all') {
    handles.push(await startPollerRole({ connection }));
  }
  if (role === 'refresher' || role === 'all') {
    // Refresher needs the registry to build its OAuth provider map
    const { registry } = await bootRegistry();
    handles.push(await startRefresherRole({ registry }));
    // Reaper rides the single-replica maintenance lane; it reconciles
    // orphaned 'running' runs left behind by a worker that died mid-run.
    handles.push(startReaperRole());
  }

  // Roles with no BullMQ worker (refresher) have only unref'd cron timers
  // keeping them alive, so the event loop would drain and the process exit
  // right after the first sweep. A ref'd heartbeat keeps it running until
  // SIGTERM; it's cleared on drain so shutdown still exits promptly.
  if (roleNeedsKeepAlive(role)) {
    const heartbeat = setInterval(() => {
      /* keep the event loop alive for cron-only roles */
    }, 60_000);
    handles.push({
      close: () => {
        clearInterval(heartbeat);
        return Promise.resolve();
      },
    });
  }

  console.warn(`[worker] booted role="${role}" with ${String(handles.length)} subsystem(s)`);

  // Drain on shutdown, but never hang forever: if a job won't finish within the
  // grace window we force-exit so the orchestrator doesn't SIGKILL us mid-write.
  // Unfinished jobs keep their lock and are reclaimed by another replica once it
  // expires (that's why the run queue has retries + maxStalledCount > 1).
  const SHUTDOWN_GRACE_MS = Number(process.env.NCB_SHUTDOWN_GRACE_MS ?? 25_000);
  let shuttingDown = false;
  const shutdown = async (sig: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.warn(`[worker] received ${sig}, draining (grace ${String(SHUTDOWN_GRACE_MS)}ms)…`);
    const forced = setTimeout(() => {
      console.error('[worker] drain exceeded grace window — forcing exit');
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    forced.unref();
    try {
      // Close in reverse mount order (triggers first, then runs).
      for (const h of [...handles].reverse()) await h.close();
      // Release the shared Postgres pool only after every role has drained its
      // in-flight work, so a closing sweep/run can finish its DB writes first.
      await disconnectPrisma();
    } catch (err) {
      console.error('[worker] error during drain', err);
    }
    clearTimeout(forced);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  // An unhandled REJECTION (a dropped promise) doesn't corrupt synchronous
  // state, so we log loudly and keep serving in-flight runs rather than risk a
  // restart storm. The real fix is eliminating the sources (e.g. every ioredis
  // client has an 'error' listener); this is the backstop.
  process.on('unhandledRejection', (reason) => {
    console.error('[worker] unhandledRejection (surviving)', reason);
  });
  // An uncaught EXCEPTION leaves the process in an undefined state (a half-run
  // callback, a leaked handle, a Prisma client mid-statement). Continuing to
  // execute money-moving runs on top of that is the unsafe choice. Drain and
  // exit so the orchestrator restarts us clean; any in-flight run keeps its
  // BullMQ lock, is reclaimed after it lapses, and the resume path replays
  // already-completed steps. The drain grace timer force-exits if drain hangs.
  process.on('uncaughtException', (err) => {
    console.error('[worker] uncaughtException — draining and exiting for a clean restart', err);
    void shutdown('uncaughtException');
  });
}

main().catch((err: unknown) => {
  console.error('[worker] boot failed', err);
  process.exit(1);
});
