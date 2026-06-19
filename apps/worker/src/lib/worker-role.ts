/**
 * Parse and validate the `NCB_WORKER_ROLE` env var.
 *
 * Roles map 1:1 to BullMQ subsystems so they can be deployed as separate
 * processes with independent replica counts:
 *
 * - `runs`      → consumes `ncb.runs` (CPU-heavy, bursty)
 * - `triggers`  → schedules + consumes `ncb.triggers` (I/O-light, steady)
 * - `poller`    → consumes `ncb.polls`, calls trigger.poll(), deduplicates
 * - `refresher` → background cron that proactively refreshes OAuth tokens
 * - `all`       → all roles (dev convenience)
 */
export type WorkerRole = 'runs' | 'triggers' | 'poller' | 'refresher' | 'all';

export function parseWorkerRole(raw: string | undefined): WorkerRole {
  const v = (raw ?? 'all').toLowerCase();
  if (v === '' || v === 'all') return 'all';
  if (v === 'runs') return 'runs';
  if (v === 'triggers') return 'triggers';
  if (v === 'poller') return 'poller';
  if (v === 'refresher') return 'refresher';
  throw new Error(
    `Unknown NCB_WORKER_ROLE "${String(raw)}" (expected runs|triggers|poller|refresher|all)`,
  );
}

/**
 * Roles backed by a BullMQ `Worker` (`runs`, `triggers`, `poller`, and `all`)
 * hold a ref'd Redis socket that keeps the Node event loop alive. The
 * `refresher` role mounts only the refresher + reaper cron timers, both of
 * which are `unref()`'d so they don't block a clean shutdown — which means a
 * `refresher`-only process has nothing keeping the loop alive and would exit
 * the moment its first sweep settles, silently stopping proactive OAuth token
 * refresh. Such roles need an explicit ref'd keep-alive heartbeat from the
 * entrypoint.
 */
export function roleNeedsKeepAlive(role: WorkerRole): boolean {
  return role === 'refresher';
}
