/**
 * Trigger services — pure functions over a Prisma `Tx` so they're easy to
 * unit-test with stubs. Three concerns:
 *   1. Looking up a webhook trigger by its public id (the unguessable id used
 *      in `/hooks/:publicId`).
 *   2. Capturing inbound payloads into `trigger_samples` for the data picker
 *      (capped at `SAMPLE_CAP` per trigger, evicted oldest-first).
 *   3. Idempotent ingest via `trigger_dedupe`: a caller-supplied dedupe key
 *      maps to a single delivery. Returns `false` if the key was already seen
 *      so the route can short-circuit before enqueueing.
 *
 * Flow deployment resolution lives here too: a trigger fires for the active
 * version published to its environment.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Tx } from '@ncb/db';

/** Max samples retained per trigger; older rows are evicted on capture. */
export const SAMPLE_CAP = 10;

export interface WebhookTrigger {
  id: string;
  orgId: string;
  projectId: string;
  flowId: string;
  env: 'test' | 'live';
  status: 'active' | 'paused' | 'error';
  publicId: string;
  hmacSecret: Buffer | null;
  packKey: string | null;
  packVersion: string | null;
  unitKey: string | null;
}

export interface ResolvedDeployment {
  flowVersionId: string;
  graph: unknown;
}

export async function getWebhookTriggerByPublicId(
  tx: Tx,
  publicId: string,
): Promise<WebhookTrigger | null> {
  const row = await tx.trigger.findUnique({
    where: { publicId },
    select: {
      id: true,
      orgId: true,
      projectId: true,
      flowId: true,
      env: true,
      status: true,
      publicId: true,
      hmacSecret: true,
      type: true,
      packKey: true,
      packVersion: true,
      unitKey: true,
    },
  });
  if (!row) return null;
  if (row.type !== 'webhook' || row.publicId === null) return null;
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    flowId: row.flowId,
    env: row.env === 'live' ? 'live' : 'test',
    status: row.status === 'paused' || row.status === 'error' ? row.status : 'active',
    publicId: row.publicId,
    hmacSecret: row.hmacSecret as Buffer | null,
    packKey: row.packKey,
    packVersion: row.packVersion,
    unitKey: row.unitKey,
  };
}

/**
 * Verify an HMAC-SHA256 signature in lower-case hex. Returns true when no
 * secret is configured (i.e. the trigger opts out of signature verification).
 */
export function verifyWebhookSignature(
  secret: Buffer | null,
  rawBody: Buffer,
  providedHex: string | undefined,
): boolean {
  if (!secret) return true;
  if (!providedHex) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(providedHex, 'hex');
  } catch {
    return false;
  }
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export async function captureTriggerSample(
  tx: Tx,
  triggerId: string,
  orgId: string,
  payload: unknown,
): Promise<void> {
  await tx.triggerSample.create({
    data: { triggerId, orgId, payload: payload as never },
  });
  // Evict oldest above SAMPLE_CAP.
  const stale = await tx.triggerSample.findMany({
    where: { triggerId },
    orderBy: { capturedAt: 'desc' },
    skip: SAMPLE_CAP,
    select: { id: true },
  });
  if (stale.length > 0) {
    await tx.triggerSample.deleteMany({
      where: { id: { in: stale.map((s) => s.id) } },
    });
  }
}

/**
 * Read-only check: has (triggerId, dedupeKey) already been claimed?
 *
 * Used to short-circuit obvious duplicate deliveries BEFORE doing work. It is
 * an optimization, not the correctness guard — the authoritative dedupe is the
 * deterministic BullMQ jobId (= dedupeKey) plus the post-enqueue
 * `claimDedupeKey`. Enqueue-first ordering means a crash between accepting a
 * delivery and recording it re-delivers (and BullMQ collapses the duplicate)
 * rather than marking the event seen but never running it.
 */
export async function isDedupeKeyClaimed(
  tx: Tx,
  triggerId: string,
  dedupeKey: string,
): Promise<boolean> {
  const existing = await tx.triggerDedupe.findUnique({
    where: { triggerId_dedupeKey: { triggerId, dedupeKey } },
    select: { triggerId: true },
  });
  return existing !== null;
}

/**
 * Atomic `INSERT ... ON CONFLICT DO NOTHING` on (triggerId, dedupeKey).
 * Returns true if a row was inserted (= first delivery), false if it already
 * existed (= duplicate, caller should drop).
 */
export async function claimDedupeKey(
  tx: Tx,
  triggerId: string,
  orgId: string,
  dedupeKey: string,
): Promise<boolean> {
  try {
    await tx.triggerDedupe.create({
      data: { triggerId, orgId, dedupeKey },
    });
    return true;
  } catch (err) {
    // P2002 = unique constraint violation
    if (err instanceof Error && 'code' in err && (err as { code: string }).code === 'P2002') {
      return false;
    }
    throw err;
  }
}

// ─── Connection-scoped (shared) webhook endpoints ──────────────────────────

export interface ConnectionWebhookRow {
  id: string;
  orgId: string;
  connectionId: string;
  env: 'test' | 'live';
  packKey: string;
  packVersion: string;
  publicId: string;
  hmacSecret: Buffer | null;
}

/** An active trigger reachable through a shared connection endpoint. */
export interface FanoutTrigger {
  id: string;
  orgId: string;
  projectId: string;
  flowId: string;
  packKey: string | null;
  packVersion: string | null;
  unitKey: string | null;
  config: Record<string, unknown>;
}

export async function getConnectionWebhookByPublicId(
  tx: Tx,
  publicId: string,
): Promise<ConnectionWebhookRow | null> {
  const row = await tx.connectionWebhook.findUnique({
    where: { publicId },
    select: {
      id: true,
      orgId: true,
      connectionId: true,
      env: true,
      packKey: true,
      packVersion: true,
      publicId: true,
      hmacSecret: true,
    },
  });
  if (!row) return null;
  return {
    id: row.id,
    orgId: row.orgId,
    connectionId: row.connectionId,
    env: row.env === 'live' ? 'live' : 'test',
    packKey: row.packKey,
    packVersion: row.packVersion,
    publicId: row.publicId,
    hmacSecret: row.hmacSecret as Buffer | null,
  };
}

/** All active webhook triggers reachable through a connection's shared endpoint. */
export async function getActiveTriggersForConnection(
  tx: Tx,
  connectionId: string,
  env: 'test' | 'live',
): Promise<FanoutTrigger[]> {
  const rows = await tx.trigger.findMany({
    where: { connectionId, env, type: 'webhook', status: 'active' },
    select: {
      id: true,
      orgId: true,
      projectId: true,
      flowId: true,
      packKey: true,
      packVersion: true,
      unitKey: true,
      config: true,
    },
  });
  return rows.map((r) => ({
    id: r.id,
    orgId: r.orgId,
    projectId: r.projectId,
    flowId: r.flowId,
    packKey: r.packKey,
    packVersion: r.packVersion,
    unitKey: r.unitKey,
    config: (r.config ?? {}) as Record<string, unknown>,
  }));
}

export async function resolveLiveDeployment(
  tx: Tx,
  flowId: string,
  env: 'test' | 'live',
): Promise<ResolvedDeployment | null> {
  const dep = await tx.flowDeployment.findUnique({
    where: { flowId_env: { flowId, env } },
    select: { flowVersionId: true },
  });
  if (!dep) return null;
  const version = await tx.flowVersion.findUnique({
    where: { id: dep.flowVersionId },
    select: { graph: true },
  });
  if (!version) return null;
  return { flowVersionId: dep.flowVersionId, graph: version.graph };
}
