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
import type { PrismaClient } from '@ncb/db';
import type { ConnectionLoader } from '@ncb/engine';
import type { PollingTriggerDefinition } from '@ncb/sdk';
import { type RunJobData } from '@ncb/engine/bullmq';
import { FlowGraphSchema } from '@ncb/engine';
import type { RunEnqueuer, TriggerStore } from './index.js';

export const POLL_QUEUE_NAME = 'ncb.polls';

export interface PollJobData {
  triggerId: string;
  packKey: string;
  triggerKey: string;
}

/** Prune dedupe rows older than this to keep the table bounded. */
const DEDUPE_TTL_DAYS = 30;

export interface PollDeps {
  store: TriggerStore;
  registry: {
    getPollingTrigger(packKey: string, triggerKey: string): PollingTriggerDefinition | null;
  };
  connectionLoader: ConnectionLoader;
  runs: RunEnqueuer;
  db: PrismaClient;
  /** Build a SafeFetch for the poll context. */
  buildFetch: () => import('@ncb/sdk').SafeFetch;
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

export async function processPollJob(
  data: PollJobData,
  deps: PollDeps,
): Promise<PollOutcome> {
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

  // 4. Read last cursor
  const cursorRow = await deps.db.triggerCursor.findUnique({
    where: { triggerId: data.triggerId },
    select: { cursor: true },
  });
  const cursor = cursorRow?.cursor ?? null;

  // 5. Call poll()
  let items: unknown[];
  let nextCursor: string | null;
  try {
    const result = await triggerDef.poll({
      connection,
      cursor,
      fetch: deps.buildFetch(),
      nodeInputs: {},  // polling triggers don't have per-node inputs in the worker yet
    });
    items = result.items;
    nextCursor = result.nextCursor;
  } catch (err) {
    return { kind: 'poll_error', detail: err instanceof Error ? err.message : String(err) };
  }

  if (items.length === 0) {
    if (nextCursor) {
      await deps.db.triggerCursor.upsert({
        where: { triggerId: data.triggerId },
        create: { triggerId: data.triggerId, cursor: nextCursor },
        update: { cursor: nextCursor },
      });
    }
    return { kind: 'ok', newItems: 0, cursor: nextCursor };
  }

  // 6. Load deployment once (same for all items)
  const dep = await deps.store.resolveDeployment(trigger.flowId, trigger.env);
  if (!dep) return { kind: 'no_deployment' };
  const parsed = FlowGraphSchema.safeParse(dep.graph);
  if (!parsed.success) return { kind: 'bad_graph', detail: parsed.error.message };

  // 7. Deduplicate and enqueue
  let newItems = 0;
  for (const item of items) {
    const key = triggerDef.dedupeKey(item);
    const existing = await deps.db.triggerDedupe.findUnique({
      where: { triggerId_dedupeKey: { triggerId: data.triggerId, dedupeKey: key } },
    });
    if (existing) continue;

    // Insert dedupe row
    await deps.db.triggerDedupe.create({
      data: { triggerId: data.triggerId, dedupeKey: key, orgId: trigger.orgId },
    });

    // Enqueue run
    const runId = deps.runId ? deps.runId() : randomUUID();
    const payload: RunJobData = {
      runId,
      orgId: trigger.orgId,
      graph: parsed.data,
      triggerInput: item,
      mode: trigger.env === 'live' ? 'live' : 'test',
    };
    await deps.runs.add('run.execute', payload, { jobId: runId });
    newItems += 1;
    log(`enqueued run ${runId} for trigger ${data.triggerId}`, { dedupeKey: key });
  }

  // 8. Persist cursor and prune old dedupe rows
  if (nextCursor) {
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
