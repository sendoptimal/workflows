/**
 * Run-lifecycle timing — single-sourced because these values carry a hard
 * ordering invariant that previously lived split across two files (runs.ts and
 * reaper.ts) with no enforcement.
 *
 * Invariant: the per-run wall-clock deadline MUST be well under the reaper's
 * stuck threshold. A runaway run then self-terminates (recorded terminal
 * `failed`, not retried) before the reaper backstop fires. If an operator
 * raises `NCB_RUN_DEADLINE_MS` past `NCB_RUN_STUCK_MS` (or lowers the threshold
 * below the deadline), the reaper can mark a still-legitimately-running run
 * `failed` while its job is live — a DB status that contradicts reality.
 */
export const DEFAULT_RUN_DEADLINE_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_RUN_STUCK_MS = 30 * 60 * 1000; // 30 minutes
export const DEFAULT_REAPER_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

export interface RunTiming {
  runDeadlineMs: number;
  stuckAfterMs: number;
  reaperIntervalMs: number;
}

export function resolveRunTiming(env: NodeJS.ProcessEnv = process.env): RunTiming {
  return {
    runDeadlineMs: Number(env.NCB_RUN_DEADLINE_MS ?? DEFAULT_RUN_DEADLINE_MS),
    stuckAfterMs: Number(env.NCB_RUN_STUCK_MS ?? DEFAULT_RUN_STUCK_MS),
    reaperIntervalMs: Number(env.NCB_REAPER_INTERVAL_MS ?? DEFAULT_REAPER_INTERVAL_MS),
  };
}

/** Returns a warning message if the deadline<stuck invariant is violated, else null. */
export function checkRunTimingInvariant(t: RunTiming): string | null {
  if (!(t.runDeadlineMs < t.stuckAfterMs)) {
    return `NCB_RUN_DEADLINE_MS (${t.runDeadlineMs}ms) must be < NCB_RUN_STUCK_MS (${t.stuckAfterMs}ms) — otherwise the reaper can mark live runs as failed`;
  }
  return null;
}
