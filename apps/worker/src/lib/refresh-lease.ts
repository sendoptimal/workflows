/**
 * Single-flight lease for OAuth token refresh.
 *
 * The refresher cron and the on-demand connection loader can both decide to
 * refresh the same connection at the same time. With rotating/single-use
 * refresh tokens that double-POST consumes the token in one request and makes
 * the other fail with `invalid_grant` — which (post error-classification) is
 * treated as permanent and would wrongly expire a healthy connection. This
 * lease makes exactly one path refresh at a time.
 *
 * Implemented as an atomic compare-and-set on `Connection.refreshLeaseUntil`
 * (a single `UPDATE … WHERE lease is free`), so it's correct across processes
 * with no extra infrastructure. The lease auto-expires, so a crashed holder
 * never blocks refresh forever.
 *
 * BEST-EFFORT: any DB error acquiring the lease returns `'error'`, and callers
 * proceed WITHOUT the lock — so a bug here can never be worse than the
 * pre-lease behavior (it just degrades to "no coordination").
 */
import { getPrismaClient } from '@ncb/db';

/** How long a refresh may hold the lease before it auto-expires. */
const LEASE_MS = 30_000;

export type RefreshLeaseResult = 'acquired' | 'held-by-other' | 'error';

/**
 * Try to claim the refresh lease for a connection.
 *  - `'acquired'`     → you hold it; refresh, then call {@link releaseRefreshLease}.
 *  - `'held-by-other'`→ another path is refreshing; do NOT refresh.
 *  - `'error'`        → DB error; proceed best-effort WITHOUT a lock, don't release.
 */
export async function acquireRefreshLease(connectionId: string): Promise<RefreshLeaseResult> {
  try {
    const db = getPrismaClient();
    const now = new Date();
    const res = await db.connection.updateMany({
      where: {
        id: connectionId,
        OR: [{ refreshLeaseUntil: null }, { refreshLeaseUntil: { lt: now } }],
      },
      data: { refreshLeaseUntil: new Date(now.getTime() + LEASE_MS) },
    });
    return res.count === 1 ? 'acquired' : 'held-by-other';
  } catch {
    return 'error';
  }
}

/** Release a lease acquired with `'acquired'`. Best-effort. */
export async function releaseRefreshLease(connectionId: string): Promise<void> {
  try {
    const db = getPrismaClient();
    await db.connection.updateMany({
      where: { id: connectionId },
      data: { refreshLeaseUntil: null },
    });
  } catch {
    // Best-effort: the lease auto-expires anyway.
  }
}
