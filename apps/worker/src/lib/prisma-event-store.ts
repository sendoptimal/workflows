/**
 * Postgres-backed EventStore.
 *
 * Each append does TWO things:
 *   1. Insert the raw event into `run_events` — the append-only SOURCE OF TRUTH.
 *      This write is always durable (bounded retry, then throw) so the
 *      authoritative history can never be silently lost; from it the Run/RunStep
 *      projections can always be rebuilt (see fold()).
 *   2. Fold the event into the Run / RunStep / RunLog projection tables so run
 *      state is queryable without replaying the log.
 *
 * Event → DB mapping:
 *   run.started      → UPSERT Run (status='running')
 *   step.started     → UPSERT RunStep (status='running')
 *   step.completed   → UPSERT RunStep (status='succeeded', output, durationMs)
 *   step.retried     → UPDATE RunStep (attempt, status='running')
 *   step.failed      → UPDATE RunStep (status='failed', errorCode, errorMessage) + INSERT RunLog
 *   run.completed    → UPDATE Run (status='succeeded', finishedAt, durationMs)
 *   run.failed       → UPDATE Run (status='failed', finishedAt) + INSERT RunLog
 *   run.filtered     → UPDATE Run (status='filtered', finishedAt) + INSERT RunLog (info)
 *
 * Durability contract (see DURABILITY note below): a CRITICAL event whose write
 * cannot be persisted (after bounded retry of transient Neon blips) THROWS, so
 * the job fails and BullMQ re-queues it — the resume path then replays steps
 * that already completed. A non-critical event (observability only) degrades to
 * a warning so a logging blip never takes down a live run.
 */
import { randomUUID } from 'node:crypto';
import { getPrismaClient, enterTenant } from '@ncb/db';
import type { EventStore, AppendableEvent, RunEvent } from '@ncb/engine';

export interface RunMeta {
  projectId: string;
  flowId: string;
  flowVersionId: string;
  triggerId?: string | null;
  env: string;
  inputPayload?: unknown;
}

/**
 * DURABILITY: events whose loss corrupts run state and MUST NOT be silently
 * dropped.
 *  - `run.started` / terminal events → the Run row's existence + terminal
 *    status (I1: every run reaches a recorded terminal state, no zombies, no
 *    "ran but no row").
 *  - `step.completed` → the resume memo. `loadPriorOutputs` reads succeeded
 *    RunSteps to skip already-done side effects on a retry; losing this write
 *    means a non-idempotent step (charge, email) re-fires (I2/I3).
 * Everything else (`step.started`, `step.retried`, `step.failed`, run logs) is
 * observability — losing it is degraded UX, not a correctness break.
 */
const CRITICAL_EVENTS: ReadonlySet<string> = new Set([
  'run.started',
  'step.completed',
  'run.completed',
  'run.failed',
  'run.filtered',
]);

const PERSIST_ATTEMPTS = 3;
const PERSIST_BACKOFF_MS = 150;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Run a DB write with a few quick retries so a transient Neon hiccup
 * (connection reset, brief unavailability, pool churn during autoscale) becomes
 * a retry instead of a dropped write. Throws the last error if all attempts
 * fail — the caller decides whether that's fatal (critical) or loggable.
 */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < PERSIST_ATTEMPTS; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < PERSIST_ATTEMPTS - 1) await sleep(PERSIST_BACKOFF_MS * (i + 1));
    }
  }
  throw lastErr;
}

/** P2002 = Prisma unique-constraint violation (row already exists). */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Create a Prisma-backed EventStore scoped to one run.
 * `meta` contains the fields needed to create the Run row on `run.started`.
 */
export function createPrismaEventStore(orgId: string, meta: RunMeta): EventStore {
  let seq = 0;
  let runStartedAt: Date | null = null;

  return {
    async append(input: AppendableEvent): Promise<RunEvent> {
      seq += 1;
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const ev: RunEvent = { ...input, id, createdAt, seq };

      // Enter tenant RLS context
      enterTenant({ orgId });
      const db = getPrismaClient();

      // (1) Durable source-of-truth append FIRST. `run_events` is the authority;
      // the projection writes below are derived state that can be rebuilt from
      // it. So this insert ALWAYS retries transient blips and then throws — a
      // failed job re-queues and the resume path replays — rather than ever
      // silently dropping an event from the authoritative history.
      try {
        await withRetry(() =>
          db.runEvent.create({
            data: {
              id,
              orgId,
              runId: input.runId,
              nodeId: input.nodeId ?? null,
              attempt: input.attempt ?? null,
              type: input.type,
              payload: (input.payload ?? {}) as never,
              createdAt: new Date(createdAt),
            },
          }),
        );
      } catch (err) {
        // P2002: this exact event id already persisted (a within-append retry
        // whose first write actually committed before the ack was lost) — the
        // event IS in the log, so treat as success.
        if (!isUniqueViolation(err)) {
          console.error(
            `[PrismaEventStore] failed to persist run_event ${input.type} for run ${input.runId} — failing the job for retry:`,
            err,
          );
          throw err instanceof Error ? err : new Error(String(err));
        }
      }

      // Best-effort side-write (run logs): a logging blip must never fail a run.
      const bestEffort = async (fn: () => Promise<unknown>): Promise<void> => {
        try {
          await fn();
        } catch (err) {
          console.warn(`[PrismaEventStore] non-critical write for ${input.type} failed:`, err);
        }
      };

      try {
        switch (input.type) {
          case 'run.started': {
            runStartedAt = new Date();
            // Idempotent: a job retry replays run.started. Upserting (vs create)
            // means the second attempt resets the row to running instead of
            // throwing a unique violation and wedging the run in a retry loop.
            await withRetry(() =>
              db.run.upsert({
                where: { id: input.runId },
                create: {
                  id: input.runId,
                  orgId,
                  projectId: meta.projectId,
                  flowId: meta.flowId,
                  flowVersionId: meta.flowVersionId,
                  triggerId: meta.triggerId ?? null,
                  env: meta.env,
                  status: 'running',
                  startedAt: runStartedAt,
                  concurrencyKey: `org:${orgId}`,
                  inputPayload: (meta.inputPayload ?? null) as never,
                },
                update: { status: 'running', startedAt: runStartedAt },
              }),
            );
            break;
          }

          case 'step.started': {
            const p = input.payload as {
              packKey?: string;
              packVersion?: string;
              unitKey?: string;
              unitVersion?: number;
              input?: unknown;
            };
            await withRetry(() =>
              db.runStep.upsert({
                where: {
                  runId_nodeId_attempt: {
                    runId: input.runId,
                    nodeId: input.nodeId ?? '',
                    attempt: input.attempt ?? 1,
                  },
                },
                create: {
                  id: randomUUID(),
                  orgId,
                  runId: input.runId,
                  nodeId: input.nodeId ?? '',
                  packKey: p.packKey ?? '',
                  packVersion: p.packVersion ?? '',
                  unitKey: p.unitKey ?? '',
                  unitVersion: p.unitVersion ?? 1,
                  status: 'running',
                  attempt: input.attempt ?? 1,
                  startedAt: new Date(),
                  input: (p.input ?? null) as never,
                },
                update: {
                  status: 'running',
                  startedAt: new Date(),
                  input: (p.input ?? null) as never,
                },
              }),
            );
            break;
          }

          case 'step.completed': {
            const p = input.payload as { output?: unknown; durationMs?: number };
            // UPSERT (not updateMany): if the `step.started` write was lost (a
            // transient blip that degraded to a warning), updateMany would match
            // 0 rows and the resume memo would be silently lost. Upserting on the
            // unique (runId,nodeId,attempt) guarantees the succeeded row + output
            // exist no matter what — so loadPriorOutputs can always replay it.
            await withRetry(() =>
              db.runStep.upsert({
                where: {
                  runId_nodeId_attempt: {
                    runId: input.runId,
                    nodeId: input.nodeId ?? '',
                    attempt: input.attempt ?? 1,
                  },
                },
                create: {
                  id: randomUUID(),
                  orgId,
                  runId: input.runId,
                  nodeId: input.nodeId ?? '',
                  packKey: '',
                  packVersion: '',
                  unitKey: '',
                  unitVersion: 1,
                  status: 'succeeded',
                  attempt: input.attempt ?? 1,
                  startedAt: new Date(),
                  finishedAt: new Date(),
                  durationMs: p.durationMs ?? null,
                  output: (p.output ?? null) as never,
                },
                update: {
                  status: 'succeeded',
                  finishedAt: new Date(),
                  durationMs: p.durationMs ?? null,
                  output: (p.output ?? null) as never,
                },
              }),
            );
            break;
          }

          case 'step.retried': {
            await withRetry(() =>
              db.runStep.updateMany({
                where: {
                  runId: input.runId,
                  nodeId: input.nodeId ?? '',
                  attempt: (input.attempt ?? 2) - 1,
                },
                data: { status: 'failed', finishedAt: new Date() },
              }),
            );
            break;
          }

          case 'step.failed': {
            const p = input.payload as {
              errorCode?: string;
              errorMessage?: string;
              durationMs?: number;
            };
            await withRetry(() =>
              db.runStep.updateMany({
                where: {
                  runId: input.runId,
                  nodeId: input.nodeId ?? '',
                  attempt: input.attempt ?? 1,
                },
                data: {
                  status: 'failed',
                  finishedAt: new Date(),
                  durationMs: p.durationMs ?? null,
                  errorCode: p.errorCode ?? null,
                  errorMessage: p.errorMessage ?? null,
                },
              }),
            );
            await bestEffort(() =>
              db.runLog.create({
                data: {
                  id: randomUUID(),
                  orgId,
                  runId: input.runId,
                  nodeId: input.nodeId ?? null,
                  level: 'error',
                  message: p.errorMessage ?? p.errorCode ?? 'Step failed',
                },
              }),
            );
            break;
          }

          case 'run.completed': {
            const now = new Date();
            const durationMs = runStartedAt ? now.getTime() - runStartedAt.getTime() : null;
            await withRetry(() =>
              db.run.update({
                where: { id: input.runId },
                data: { status: 'succeeded', finishedAt: now, durationMs },
              }),
            );
            break;
          }

          case 'run.failed': {
            const p = input.payload as {
              errorCode?: string;
              errorMessage?: string;
              nodeId?: string;
            };
            const now = new Date();
            const durationMs = runStartedAt ? now.getTime() - runStartedAt.getTime() : null;
            await withRetry(() =>
              db.run.update({
                where: { id: input.runId },
                data: { status: 'failed', finishedAt: now, durationMs },
              }),
            );
            const msg = p.errorMessage ?? p.errorCode ?? 'Run failed';
            await bestEffort(() =>
              db.runLog.create({
                data: {
                  id: randomUUID(),
                  orgId,
                  runId: input.runId,
                  nodeId: p.nodeId ?? null,
                  level: 'error',
                  message: msg,
                },
              }),
            );
            break;
          }

          case 'run.filtered': {
            const p = input.payload as { nodeId?: string; reason?: string };
            const now = new Date();
            const durationMs = runStartedAt ? now.getTime() - runStartedAt.getTime() : null;
            await withRetry(() =>
              db.run.update({
                where: { id: input.runId },
                data: { status: 'filtered', finishedAt: now, durationMs },
              }),
            );
            await bestEffort(() =>
              db.runLog.create({
                data: {
                  id: randomUUID(),
                  orgId,
                  runId: input.runId,
                  nodeId: p.nodeId ?? null,
                  level: 'info',
                  message: p.reason ?? 'Run stopped by filter',
                },
              }),
            );
            break;
          }

          default:
            break;
        }
      } catch (err) {
        // A run.started replay that lost the race is fine — the row exists.
        if (input.type === 'run.started' && isUniqueViolation(err)) {
          return ev;
        }
        if (CRITICAL_EVENTS.has(input.type)) {
          // DURABILITY: do NOT swallow. Failing here makes the job throw, BullMQ
          // re-queues it, and the resume path replays already-completed steps —
          // a transient dependency outage degrades to a retry, never to silent
          // state loss or a double-fired side effect.
          console.error(
            `[PrismaEventStore] CRITICAL event ${input.type} for run ${input.runId} failed to persist — failing the job for retry:`,
            err,
          );
          throw err instanceof Error ? err : new Error(String(err));
        }
        // Non-critical (observability): warn and let the run continue.
        console.warn(`[PrismaEventStore] failed to persist event ${input.type}:`, err);
      }

      return ev;
    },

    // Read the authoritative log back (replay / projection rebuild / diagnostics).
    // Not on the live execution path. Ordered by append time; `seq` is synthesized
    // from row order (the DB has no seq column — sub-millisecond ties are possible
    // but rare and only affect replay ordering, never live state).
    async list(runId: string): Promise<RunEvent[]> {
      enterTenant({ orgId });
      const db = getPrismaClient();
      const rows = await db.runEvent.findMany({
        where: { runId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map((r, i) => ({
        id: r.id,
        runId: r.runId,
        orgId: r.orgId,
        nodeId: r.nodeId,
        attempt: r.attempt,
        type: r.type as RunEvent['type'],
        payload: (r.payload ?? {}) as Record<string, unknown>,
        createdAt: r.createdAt.toISOString(),
        seq: i + 1,
      }));
    },
  };
}
