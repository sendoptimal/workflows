/**
 * Poll processor — the core logic executed by the poller worker for each
 * `ncb.polls` job. This is the real implementation that replaces the stub
 * in the trigger worker.
 *
 * Flow per job:
 *   1. Load the polling trigger definition from the registry
 *   2. Decrypt the connection credential (OAuth token) via ConnectionLoader
 *   3. Read the last cursor from TriggerCursor
 *   4. Call `trigger.poll({ connection, cursor, fetch })`
 *   5. For each returned item, check TriggerDedupe → skip if seen
 *   6. Insert dedup rows for new items
 *   7. Enqueue a `ncb.runs` job per new item
 *   8. Upsert TriggerCursor with nextCursor
 *
 * Dedup retention: rows older than DEDUPE_TTL_DAYS are pruned after each poll
 * to prevent unbounded table growth.
 */
import { randomUUID } from 'node:crypto';
import { Queue, type ConnectionOptions } from 'bullmq';
import type { PrismaClient } from '@ncb/db';
import type { ConnectionLoader } from '@ncb/engine';
import type { PollingTriggerDefinition, SafeFetch } from '@ncb/sdk';
import { TRIGGER_JOB_OPTIONS, RUN_JOB_NAME, type RunJobData } from '@ncb/engine/bullmq';
import { FlowGraphSchema } from '@ncb/engine';
import type { RunEnqueuer, TriggerStore } from './index.js';

export const POLL_QUEUE_NAME = 'ncb.polls';
/** Job name for poll-execute jobs. Single-sourced so producer/consumer agree. */
export const POLL_JOB_NAME = 'poll.execute';

/** Poll-dispatch queue with retry + bounded retention (shared fan-out opts). */
export function createPollQueue(connection: ConnectionOptions): Queue<PollJobData> {
  return new Queue<PollJobData>(POLL_QUEUE_NAME, {
    connection,
    defaultJobOptions: TRIGGER_JOB_OPTIONS,
  });
}

export interface PollJobData {
  triggerId: string;
  packKey: string;
  triggerKey: string;
}

/** Prune dedupe rows older than this to keep the table bounded. */
const DEDUPE_TTL_DAYS = 30;

/** True for a Prisma unique-constraint violation (P2002). */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2002'
  );
}

export interface PollDeps {
  store: TriggerStore;
  registry: {
    getPollingTrigger(packKey: string, triggerKey: string): PollingTriggerDefinition | null;
  };
  connectionLoader: ConnectionLoader;
  runs: RunEnqueuer;
  db: PrismaClient;
  /** Build a SafeFetch for the poll context. */
  buildFetch: () => SafeFetch;
  runId?: () => string;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

export type PollOutcome =
  | { kind: 'no_trigger_def' }
  | { kind: 'trigger_missing' }
  | { kind: 'trigger_paused' }
  | { kind: 'no_connection' }
  | { kind: 'no_deployment' }
  | { kind: 'bad_graph'; detail: string }
  | { kind: 'connection_error'; detail: string }
  | { kind: 'poll_error'; detail: string }
  | { kind: 'ok'; newItems: number; cursor: string | null };

export async function processPollJob(data: PollJobData, deps: PollDeps): Promise<PollOutcome> {
  const log = deps.log ?? ((msg) => console.warn(`[poller] ${msg}`));

  // 1. Load trigger record
  const trigger = await deps.store.loadTrigger(data.triggerId);
  if (!trigger) return { kind: 'trigger_missing' };
  if (trigger.status !== 'active') return { kind: 'trigger_paused' };
  if (!trigger.connectionId) return { kind: 'no_connection' };

  // 2. Look up the poll() function from registry
  const triggerDef = deps.registry.getPollingTrigger(data.packKey, data.triggerKey);
  if (!triggerDef) return { kind: 'no_trigger_def' };

  // 3. Load & decrypt connection
  let connection: unknown;
  try {
    connection = await deps.connectionLoader(trigger.connectionId);
    if (!connection) return { kind: 'no_connection' };
  } catch (err) {
    return { kind: 'connection_error', detail: err instanceof Error ? err.message : String(err) };
  }

  // 4. Resolve the deployed flow once. We need it BEFORE polling so the
  //    trigger node's configured inputs (filters like Gmail label/query/from)
  //    can be passed to poll() — mirroring how the webhook ingress (hooks.ts)
  //    sources nodeInputs from the start node. We also reuse the parsed graph
  //    to enqueue runs below, avoiding a second deployment lookup.
  const dep = await deps.store.resolveDeployment(trigger.flowId, trigger.env);
  if (!dep) return { kind: 'no_deployment' };
  const parsed = FlowGraphSchema.safeParse(dep.graph);
  if (!parsed.success) return { kind: 'bad_graph', detail: parsed.error.message };
  const startNode = parsed.data.nodes.find((n) => n.id === parsed.data.startNodeId) as
    | { inputs?: Record<string, unknown> }
    | undefined;
  const nodeInputs = startNode?.inputs ?? {};

  // 5. Read last cursor
  const cursorRow = await deps.db.triggerCursor.findUnique({
    where: { triggerId: data.triggerId },
    select: { cursor: true },
  });
  const cursor = cursorRow?.cursor ?? null;

  // 6. Call poll() with the trigger's configured inputs.
  let items: unknown[];
  let nextCursor: string | null;
  try {
    const result = await triggerDef.poll({
      connection,
      cursor,
      fetch: deps.buildFetch(),
      nodeInputs,
    });
    items = result.items;
    nextCursor = result.nextCursor;
  } catch (err) {
    return { kind: 'poll_error', detail: err instanceof Error ? err.message : String(err) };
  }

  if (items.length === 0) {
    // Persist on any non-null cursor. Per the PollResult contract, `null` means
    // "leave unchanged" — an empty string is a VALID cursor value (e.g. the
    // Postgres trigger's empty-table baseline sentinel). A truthiness check here
    // silently dropped that baseline, so the first rows were never fired.
    if (nextCursor !== null) {
      await deps.db.triggerCursor.upsert({
        where: { triggerId: data.triggerId },
        create: { triggerId: data.triggerId, cursor: nextCursor },
        update: { cursor: nextCursor },
      });
    }
    return { kind: 'ok', newItems: 0, cursor: nextCursor };
  }

  // 7. Deduplicate and enqueue (graph already resolved + parsed in step 4)
  let newItems = 0;
  for (const item of items) {
    const key = triggerDef.dedupeKey(item);
    const existing = await deps.db.triggerDedupe.findUnique({
      where: { triggerId_dedupeKey: { triggerId: data.triggerId, dedupeKey: key } },
    });
    if (existing) continue;

    // Enqueue the run BEFORE writing the dedupe row. If the process dies
    // between the two, the item is re-fetched next poll and re-enqueued rather
    // than being marked "seen" yet never run (a silent lost event). The run
    // jobId is derived from (trigger, dedupeKey) so a re-enqueue of the same
    // item is a BullMQ no-op — at-least-once delivery without duplicate runs.
    const runId = deps.runId ? deps.runId() : randomUUID();
    const payload: RunJobData = {
      runId,
      orgId: trigger.orgId,
      // Same as the schedule path: carry the full run context so poll-fired
      // runs persist their event history instead of falling back to in-memory.
      projectId: trigger.projectId,
      flowId: trigger.flowId,
      flowVersionId: dep.flowVersionId,
      triggerId: trigger.id,
      env: trigger.env,
      graph: parsed.data,
      triggerInput: item,
      mode: trigger.env === 'live' ? 'live' : 'test',
    };
    await deps.runs.add(RUN_JOB_NAME, payload, { jobId: `${data.triggerId}:${key}` });

    // Mark the item seen. A concurrent poll for the same trigger may race us to
    // the same key; treat the unique-constraint violation as "already handled"
    // instead of throwing and aborting the whole poll (which would strand the
    // cursor and re-process every item on the next cycle).
    try {
      await deps.db.triggerDedupe.create({
        data: { triggerId: data.triggerId, dedupeKey: key, orgId: trigger.orgId },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    newItems += 1;
    log(`enqueued run ${runId} for trigger ${data.triggerId}`, { dedupeKey: key });
  }

  // 8. Persist cursor and prune old dedupe rows (see note above: null = unchanged,
  // empty string = a real cursor value that must be persisted).
  if (nextCursor !== null) {
    await deps.db.triggerCursor.upsert({
      where: { triggerId: data.triggerId },
      create: { triggerId: data.triggerId, cursor: nextCursor },
      update: { cursor: nextCursor },
    });
  }

  // Prune old dedupe rows (best-effort, non-blocking)
  const cutoff = new Date(Date.now() - DEDUPE_TTL_DAYS * 86_400_000);
  deps.db.triggerDedupe
    .deleteMany({ where: { triggerId: data.triggerId, capturedAt: { lt: cutoff } } })
    .catch((e: unknown) => log(`dedupe prune failed: ${String(e)}`));

  return { kind: 'ok', newItems, cursor: nextCursor };
}
