/**
 * Refresher role — lightweight background cron that proactively refreshes
 * OAuth tokens before they expire, across all active connections.
 *
 * Why separate from the on-demand refresh in connection-loader.ts?
 *   - The on-demand refresh adds latency to the first step of a run.
 *   - Polling triggers call the external API directly in the poller worker;
 *     an expired token there means a missed poll cycle.
 *   - This role ensures tokens stay valid even for connections that have not
 *     been used recently.
 *
 * Runs on a configurable interval (default 15 minutes). Scans connections
 * where authType='oauth2' and status='active' with expiresAt within the
 * refresh window (default 60 minutes ahead). Refreshes each one, persists
 * new tokens. On refresh failure, marks the connection expired.
 *
 * Deployed as NCB_WORKER_ROLE=refresher — a single replica is enough.
 */
import { getPrismaClient, withTenantTx, enterTenant } from '@ncb/db';
import { staticKekProvider, loadKekFromEnv, decryptJson, encryptJson } from '@ncb/crypto';
import { refreshOAuth2Token, OAuth2RefreshError } from '../lib/token-refresh.js';
import { acquireRefreshLease, releaseRefreshLease } from '../lib/refresh-lease.js';
import type { UnitRegistry } from '../registry/registry.js';

/** Refresh tokens expiring within this window. */
const REFRESH_WINDOW_MS = 60 * 60 * 1000; // 60 minutes
/** How often to scan for near-expiry tokens. */
const DEFAULT_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

export interface StartRefresherRoleOptions {
  registry: UnitRegistry;
  intervalMs?: number;
  log?: (msg: string) => void;
}

export interface RefresherRoleHandle {
  close(): Promise<void>;
}

/**
 * Shape of the decrypted OAuth2 credential blob. `decryptJson` is generic and
 * defaults to `unknown`; typing it explicitly here keeps the subsequent field
 * reads type-safe instead of flowing through an untyped value.
 */
interface DecryptedCredential {
  kind?: string;
  accessToken?: string;
  refreshToken?: string | null;
  expiresAt?: number | null;
  [key: string]: unknown;
}

export function startRefresherRole(opts: StartRefresherRoleOptions): Promise<RefresherRoleHandle> {
  const log =
    opts.log ??
    ((m: string): void => {
      console.warn(m);
    });
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;

  // NCB_KEK is base64-encoded 32 bytes — must match how the API encrypts.
  const kekBytes = loadKekFromEnv();
  if (!kekBytes) {
    log('[worker:refresher] NCB_KEK not set — skipping token refresh');
    return Promise.resolve({ close: () => Promise.resolve() });
  }
  const kek = staticKekProvider(kekBytes);

  // Build OAuth provider config map from registry
  const oauthMap = new Map<
    string,
    {
      tokenUrl: string;
      clientId: string;
      clientSecret: string;
      tokenAuthMethod: 'client_secret_post' | 'client_secret_basic';
    }
  >();
  for (const { packKey, provider } of opts.registry.listOAuthProviders()) {
    const slug = packKey.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const clientId = process.env[`NCB_OAUTH_${slug}__CLIENT_ID`];
    const clientSecret = process.env[`NCB_OAUTH_${slug}__CLIENT_SECRET`];
    if (clientId && clientSecret) {
      oauthMap.set(packKey, {
        tokenUrl: provider.tokenUrl,
        clientId,
        clientSecret,
        tokenAuthMethod: provider.tokenAuthMethod ?? 'client_secret_post',
      });
    }
  }

  let running = true;
  // The currently-executing sweep, so close() can await it instead of letting
  // process.exit() kill a token-rotation write mid-flight (a rotated refresh
  // token would be lost while the old one was already consumed at the provider).
  let inFlight: Promise<void> = Promise.resolve();

  async function runOnce(): Promise<void> {
    const db = getPrismaClient();
    const cutoff = new Date(Date.now() + REFRESH_WINDOW_MS);

    // Find all active OAuth2 connections expiring within the window
    // expiresAt is stored in seconds (Unix timestamp) inside the encrypted JSON.
    // We can't filter by it in SQL, so we load all active oauth2 rows and filter in-process.
    // For scale, add an index on a plaintext `expiresAtApprox` column later.
    const rows = await db.connection.findMany({
      where: { authType: 'oauth2', status: 'active' },
      select: {
        id: true,
        orgId: true,
        projectId: true,
        packKey: true,
        credential: true,
        kekVersion: true,
      },
    });

    log(`[worker:refresher] scanning ${String(rows.length)} active oauth2 connection(s)`);
    let refreshed = 0;
    let expired = 0;

    for (const row of rows) {
      // Stop promptly on shutdown rather than rotating the whole backlog.
      if (!running) break;
      try {
        const payload = decryptJson<DecryptedCredential>(row.credential, kek);

        if (payload.kind !== 'oauth2') continue;

        const rawExpiry = typeof payload.expiresAt === 'number' ? payload.expiresAt : null;
        if (!rawExpiry) continue; // no expiry info

        // expiresAt may be seconds (new) or milliseconds (old connections).
        // Values > 1e12 are milliseconds (convert to ms for comparison); else already seconds → ×1000.
        const expiresAtMs = rawExpiry > 1e12 ? rawExpiry : rawExpiry * 1000;
        if (expiresAtMs > cutoff.getTime()) continue; // not expiring soon

        const providerConfig = oauthMap.get(row.packKey);
        if (!providerConfig) continue; // no client creds configured

        const refreshToken = typeof payload.refreshToken === 'string' ? payload.refreshToken : null;
        if (!refreshToken) continue; // can't refresh without a refresh token

        // Single-flight with the on-demand loader (and other refresher replicas)
        // so the same rotating refresh token isn't POSTed twice.
        const lease = await acquireRefreshLease(row.id);
        if (lease === 'held-by-other') {
          log(`[worker:refresher] connection ${row.id} already being refreshed — skipping`);
          continue;
        }
        // When we hold the lease, re-read so we POST the CURRENT refresh token (a
        // concurrent loader may have rotated it) and skip if it's already fresh.
        let currentRefreshToken = refreshToken;
        let currentRawExpiry = rawExpiry;
        if (lease === 'acquired') {
          try {
            const reread = await db.connection.findUnique({
              where: { id: row.id },
              select: { credential: true },
            });
            const fresh = reread ? decryptJson<DecryptedCredential>(reread.credential, kek) : null;
            if (fresh?.kind === 'oauth2') {
              const fExpiry = typeof fresh.expiresAt === 'number' ? fresh.expiresAt : null;
              const fExpMs = fExpiry ? (fExpiry > 1e12 ? fExpiry : fExpiry * 1000) : null;
              if (fExpMs !== null && fExpMs > cutoff.getTime()) {
                await releaseRefreshLease(row.id); // already refreshed — nothing to do
                continue;
              }
              if (typeof fresh.refreshToken === 'string') currentRefreshToken = fresh.refreshToken;
              if (fExpiry) currentRawExpiry = fExpiry;
            }
          } catch {
            // Re-read failed — proceed with the snapshot token (best-effort).
          }
        }

        try {
          const result = await refreshOAuth2Token({
            tokenUrl: providerConfig.tokenUrl,
            clientId: providerConfig.clientId,
            clientSecret: providerConfig.clientSecret,
            refreshToken: currentRefreshToken,
            tokenAuthMethod: providerConfig.tokenAuthMethod,
          });

          const newPayload = {
            ...payload,
            accessToken: result.accessToken,
            refreshToken: result.refreshToken ?? currentRefreshToken,
            // Always persist in seconds (normalize any legacy ms value).
            expiresAt: result.expiresIn
              ? Math.floor(Date.now() / 1000) + result.expiresIn
              : currentRawExpiry && currentRawExpiry > 1e12
                ? Math.floor(currentRawExpiry / 1000)
                : currentRawExpiry,
          };

          const blob = encryptJson(newPayload, kek);
          enterTenant({ orgId: row.orgId, projectId: row.projectId });
          await withTenantTx(async (tx) => {
            await tx.connection.update({
              where: { id: row.id },
              data: {
                credential: Buffer.from(blob.bytes),
                kekVersion: blob.kekVersion,
                status: 'active',
              },
            });
          });
          refreshed += 1;
          log(`[worker:refresher] refreshed connection ${row.id} (${row.packKey})`);
        } catch (refreshErr) {
          // Only expire on a permanently-dead grant. A transient 5xx/429/network
          // error must NOT discard a still-valid refresh token — leave the
          // connection active and let the next cron tick retry.
          const permanent = refreshErr instanceof OAuth2RefreshError && refreshErr.permanent;
          if (!permanent) {
            log(
              `[worker:refresher] connection ${row.id} transient refresh failure — keeping active: ${String(refreshErr)}`,
            );
            continue;
          }
          enterTenant({ orgId: row.orgId, projectId: row.projectId });
          await withTenantTx(async (tx) => {
            await tx.connection.update({
              where: { id: row.id },
              data: { status: 'expired' },
            });
          });
          expired += 1;
          log(
            `[worker:refresher] connection ${row.id} refresh permanently failed — marked expired: ${String(refreshErr)}`,
          );
        } finally {
          if (lease === 'acquired') await releaseRefreshLease(row.id);
        }
      } catch (err) {
        log(`[worker:refresher] error processing connection ${row.id}: ${String(err)}`);
      }
    }

    log(`[worker:refresher] done: ${String(refreshed)} refreshed, ${String(expired)} expired`);
  }

  // Run immediately on boot, then on interval
  inFlight = runOnce().catch((e: unknown) => log(`[worker:refresher] run error: ${String(e)}`));

  const timer = setInterval(() => {
    if (!running) return;
    inFlight = runOnce().catch((e: unknown) => log(`[worker:refresher] run error: ${String(e)}`));
  }, intervalMs);
  timer.unref(); // don't keep process alive

  log(`[worker:refresher] started, interval=${String(intervalMs)}ms`);

  return Promise.resolve({
    close: async (): Promise<void> => {
      running = false;
      clearInterval(timer);
      // Let the in-flight sweep observe `running === false` and stop at the next
      // connection boundary; bounded by the worker's overall shutdown grace.
      await inFlight;
    },
  });
}
