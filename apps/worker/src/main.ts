/**
 * Worker entry point. Dispatches to one or more roles based on
 * `NCB_WORKER_ROLE` (`runs` | `triggers` | `all`, default `all`).
 *
 * In production these are deployed as separate processes/replicas — runs
 * scale with execution volume, triggers stay small. `all` is the dev
 * convenience that keeps a single `pnpm dev` watching everything.
 */
import { parseRedisUrl } from './lib/redis-connection.js';
import { parseWorkerRole } from './lib/worker-role.js';
import { startRunsRole } from './roles/runs.js';
import { startTriggersRole } from './roles/triggers.js';
import { startPollerRole } from './roles/poller.js';
import { startRefresherRole } from './roles/refresher.js';
import { bootRegistry } from './registry/index.js';

interface Closeable { close(): Promise<void> }

async function main(): Promise<void> {
  const role = parseWorkerRole(process.env.NCB_WORKER_ROLE);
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
  }

  console.warn(`[worker] booted role="${role}" with ${String(handles.length)} subsystem(s)`);

  const shutdown = async (sig: string): Promise<void> => {
    console.warn(`[worker] received ${sig}, draining…`);
    // Close in reverse mount order (triggers first, then runs).
    for (const h of [...handles].reverse()) await h.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error('[worker] boot failed', err);
  process.exit(1);
});
