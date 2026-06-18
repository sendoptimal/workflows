/**
 * Reaper role — reconciles "orphaned running" runs.
 *
 * A run's terminal status (`succeeded` / `failed` / `filtered`) is written by
 * the event store when the engine emits `run.completed` / `run.failed`. If the
 * worker is hard-killed mid-run (OOM, SIGKILL, crash), that terminal event
 * never fires and the Run row is stuck at `status='running'` forever — a zombie
 * that shows as perpetually in-flight in the UI.
 *
 * This sweep marks runs that have been `running` past a generous threshold as
 * `failed`. It does NOT re-enqueue them: job-level recovery is BullMQ's job
 * (retries + maxStalledCount reclaim a job whose worker died). The reaper only
 * repairs the DB projection so it reflects reality.
 *
 * The update is guarded by `status: 'running'`, so it can never clobber a run
 * that legitimately finished between the scan and the write, and it is safe to
 * run from multiple replicas. Deployed as part of NCB_WORKER_ROLE=refresher
 * (the single-replica maintenance lane) or `all`.
 */
import { getPrismaClient, enterTenant, withTenantTx } from '@ncb/db';
import { randomUUID } from 'node:crypto';

/** Mark runs still 'running' after this as failed. Generous to avoid killing slow-but-live runs. */
const DEFAULT_STUCK_MS = 30 * 60 * 1000; // 30 minutes
/** How often to sweep. */
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
/** Cap rows touched per sweep so a backlog can't run an unbounded transaction. */
const BATCH = 200;

export interface StartReaperRoleOptions {
  intervalMs?: number;
  stuckAfterMs?: number;
  log?: (msg: string) => void;
}

export interface ReaperRoleHandle {
  close(): Promise<void>;
}

export function startReaperRole(opts: StartReaperRoleOptions = {}): ReaperRoleHandle {
  const log =
    opts.log ??
    ((m: string): void => {
      console.warn(m);
    });
  const intervalMs =
    opts.intervalMs ?? Number(process.env.NCB_REAPER_INTERVAL_MS ?? DEFAULT_INTERVAL_MS);
  const stuckAfterMs =
    opts.stuckAfterMs ?? Number(process.env.NCB_RUN_STUCK_MS ?? DEFAULT_STUCK_MS);

  let running = true;

  async function runOnce(): Promise<void> {
    const db = getPrismaClient();
    const cutoff = new Date(Date.now() - stuckAfterMs);

    // Cross-tenant scan for stuck runs (RLS session vars aren't applied yet;
    // mirrors the refresher's cross-tenant connection scan).
    const stuck = await db.run.findMany({
      where: { status: 'running', startedAt: { lt: cutoff } },
      select: { id: true, orgId: true },
      take: BATCH,
    });
    if (stuck.length === 0) return;

    let reaped = 0;
    for (const r of stuck) {
      try {
        enterTenant({ orgId: r.orgId });
        const now = new Date();
        const updated = await withTenantTx(async (tx) => {
          // Guard on status='running': a run that finished between the scan and
          // now must not be flipped to failed.
          const res = await tx.run.updateMany({
            where: { id: r.id, status: 'running' },
            data: { status: 'failed', finishedAt: now },
          });
          if (res.count === 1) {
            await tx.runLog.create({
              data: {
                id: randomUUID(),
                orgId: r.orgId,
                runId: r.id,
                level: 'error',
                message: `Run marked failed by reaper: still 'running' after ${String(Math.round(stuckAfterMs / 60000))}m (worker likely died mid-run)`,
              },
            });
          }
          return res.count;
        });
        reaped += updated;
      } catch (err) {
        log(`[worker:reaper] failed to reap run ${r.id}: ${String(err)}`);
      }
    }

    log(`[worker:reaper] swept ${String(stuck.length)} stuck run(s), reaped ${String(reaped)}`);
  }

  // Run immediately on boot, then on interval.
  void runOnce().catch((e: unknown) => log(`[worker:reaper] run error: ${String(e)}`));

  const timer = setInterval(() => {
    if (!running) return;
    void runOnce().catch((e: unknown) => log(`[worker:reaper] run error: ${String(e)}`));
  }, intervalMs);
  timer.unref();

  log(
    `[worker:reaper] started, interval=${String(intervalMs)}ms, stuckAfter=${String(stuckAfterMs)}ms`,
  );

  return {
    close: () => {
      running = false;
      clearInterval(timer);
      return Promise.resolve();
    },
  };
}
