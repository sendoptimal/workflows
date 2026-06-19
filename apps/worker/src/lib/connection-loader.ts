/**
 * ConnectionLoader for the runs worker. Decrypts stored credentials
 * on-demand before step execution. If OAuth tokens are near expiry or
 * expired, performs a proactive refresh and persists the new tokens.
 *
 * Lifecycle:
 *   1. Load encrypted credential from DB
 *   2. Decrypt via envelope encryption (NCB_KEK)
 *   3. If OAuth2 and expiresAt is within REFRESH_THRESHOLD → refresh
 *   4. Persist refreshed tokens (update credential + version)
 *   5. Return normalized shape to unit's ctx.connection
 *   6. If refresh fails (revoked) → mark connection status='expired'
 */
import { staticKekProvider, loadKekFromEnv, encryptJson, type KekProvider } from '@ncb/crypto';
import { getPrismaClient } from '@ncb/db';
import type { ConnectionLoader } from '@ncb/engine';
import { type OAuth2CredentialPayload } from './connection-credential.js';
import { refreshOAuth2Token, OAuth2RefreshError } from './token-refresh.js';
import { acquireRefreshLease, releaseRefreshLease } from './refresh-lease.js';

/** Refresh if token expires within this window (5 minutes). */
const REFRESH_THRESHOLD_MS = 5 * 60 * 1000;

export interface ConnectionLoaderConfig {
  /** OAuth provider configs keyed by packKey for refresh. */
  oauthProviders: Map<
    string,
    {
      tokenUrl: string;
      clientId: string;
      clientSecret: string;
      tokenAuthMethod: 'client_secret_post' | 'client_secret_basic';
    }
  >;
}

/**
 * Build a ConnectionLoader backed by Prisma + envelope decryption + OAuth refresh.
 */
export function createConnectionLoader(config?: ConnectionLoaderConfig): ConnectionLoader {
  // NCB_KEK is base64-encoded 32 bytes — must match how the API encrypts
  // connections (`@ncb/crypto` loadKekFromEnv), not hex.
  const kekBytes = loadKekFromEnv();
  if (!kekBytes) {
    return () => Promise.reject(new Error('NCB_KEK env var not set — cannot decrypt connections'));
  }
  const kek = staticKekProvider(kekBytes);

  return async (connectionId: string): Promise<unknown> => {
    const db = getPrismaClient();

    // Load connection row with packKey for provider lookup
    const row = await db.connection.findUnique({
      where: { id: connectionId },
      select: { credential: true, packKey: true, status: true },
    });
    if (!row) return null;

    // If already marked expired, throw early with actionable message
    if (row.status === 'expired') {
      throw new Error(
        `Connection ${connectionId} is expired and needs re-authorization. ` +
          `Re-connect via the flow editor.`,
      );
    }

    const payload = await decryptPayload(row.credential as Buffer, kek);
    if (!payload) return null;

    // OAuth2: check expiry and refresh proactively
    if (payload.kind === 'oauth2') {
      const oauth = payload as OAuth2CredentialPayload;
      const now = Date.now();
      const expiresAtMs = oauth.expiresAt ? oauth.expiresAt * 1000 : null;
      const needsRefresh = expiresAtMs !== null && expiresAtMs - now < REFRESH_THRESHOLD_MS;

      if (needsRefresh && oauth.refreshToken) {
        const providerConfig = config?.oauthProviders.get(row.packKey);
        if (providerConfig) {
          // Single-flight: don't let this load AND the refresher cron (or another
          // concurrent run on the same connection) both POST the refresh token.
          const lease = await acquireRefreshLease(connectionId);
          if (lease === 'held-by-other') {
            // Someone else is refreshing now. Re-read: if they've already
            // persisted a fresh token, use it; otherwise use our existing token
            // (a 401 triggers the engine's auth-retry, which reloads afterwards).
            const fresh = await reloadOAuth(db, kek, connectionId);
            return fresh ?? oauth;
          }
          // 'acquired' (we hold the lease) or 'error' (best-effort: proceed without).
          // When we truly hold the lease, re-read so we POST the CURRENT refresh
          // token — a holder that finished just before us may have rotated it —
          // and skip entirely if it's already fresh.
          let current = oauth;
          if (lease === 'acquired') {
            const reread = await reloadOAuth(db, kek, connectionId);
            if (reread) {
              current = reread;
              const cExpMs = reread.expiresAt ? reread.expiresAt * 1000 : null;
              if (cExpMs !== null && cExpMs - Date.now() >= REFRESH_THRESHOLD_MS) {
                await releaseRefreshLease(connectionId);
                return reread; // already refreshed since we decided to — don't double-POST
              }
            }
          }
          try {
            const refreshed = await refreshOAuth2Token({
              tokenUrl: providerConfig.tokenUrl,
              clientId: providerConfig.clientId,
              clientSecret: providerConfig.clientSecret,
              refreshToken: current.refreshToken ?? oauth.refreshToken,
              tokenAuthMethod: providerConfig.tokenAuthMethod,
            });

            // Build updated credential
            const updatedPayload: OAuth2CredentialPayload = {
              kind: 'oauth2',
              accessToken: refreshed.accessToken,
              refreshToken: refreshed.refreshToken ?? current.refreshToken,
              expiresAt: refreshed.expiresIn
                ? Math.floor(Date.now() / 1000) + refreshed.expiresIn
                : current.expiresAt,
              scope: current.scope,
              raw: { ...current.raw, access_token: refreshed.accessToken },
            };

            // Persist refreshed tokens
            await persistRefreshedCredential(db, kek, connectionId, updatedPayload);

            console.warn(
              `[connection-loader] Refreshed OAuth token for connection ${connectionId} (pack=${row.packKey})`,
            );

            // Return the canonical credential shape (kept identical to the API's
            // loadConnectionCredential so builder test-runs and live runs match).
            return updatedPayload;
          } catch (err) {
            const permanent = err instanceof OAuth2RefreshError && err.permanent;
            if (permanent) {
              // The grant is genuinely dead (invalid_grant/invalid_client) — mark
              // expired so the user is prompted to re-authorize.
              console.error(
                `[connection-loader] Token permanently failed for ${connectionId}: ${err instanceof Error ? err.message : String(err)}`,
              );
              await markConnectionExpired(db, connectionId);
              throw new Error(
                `OAuth token expired and refresh failed for connection ${connectionId}. ` +
                  `The connection has been marked as expired — re-authorize in the flow editor.`,
                { cause: err },
              );
            }
            // Transient failure (5xx / 429 / network) — do NOT expire a connection
            // whose refresh token is still valid. Keep it active and return the
            // current credential; the next run or the refresher cron retries. The
            // step may still fail with a provider 401, but the connection isn't
            // destroyed by a blip.
            console.warn(
              `[connection-loader] Transient refresh failure for ${connectionId}; keeping connection active`,
              err,
            );
            return current;
          } finally {
            if (lease === 'acquired') await releaseRefreshLease(connectionId);
          }
        } else {
          // No provider config available — can't refresh, return stale token
          console.warn(
            `[connection-loader] Token near/past expiry for ${connectionId} but no provider config to refresh.`,
          );
        }
      } else if (needsRefresh && !oauth.refreshToken) {
        // Token expired and no refresh token — mark expired
        console.warn(
          `[connection-loader] Token expired for ${connectionId} and no refresh_token available.`,
        );
        await markConnectionExpired(db, connectionId);
        throw new Error(
          `OAuth token expired for connection ${connectionId} and no refresh token available. ` +
            `Re-authorize in the flow editor.`,
        );
      }

      // Canonical shape: the full OAuth2 payload (includes `kind: 'oauth2'`),
      // identical to what the API's loadConnectionCredential returns.
      return oauth;
    }

    // Non-OAuth: return the full `{ kind, fields }` payload unchanged — the same
    // shape the API hands the builder, so packs see one shape everywhere.
    return payload;
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function decryptPayload(credential: Buffer, kek: KekProvider) {
  const { decryptJson } = await import('@ncb/crypto');
  return decryptJson<OAuth2CredentialPayload | { kind: string; fields: Record<string, unknown> }>(
    credential,
    kek,
  );
}

/**
 * Re-read and decrypt a connection's current OAuth2 credential. Used under the
 * refresh lease to pick up a token another path may have just rotated, so we
 * never POST a stale (consumed) refresh token. Returns null if the connection
 * is gone or isn't OAuth2.
 */
async function reloadOAuth(
  db: ReturnType<typeof getPrismaClient>,
  kek: KekProvider,
  connectionId: string,
): Promise<OAuth2CredentialPayload | null> {
  const row = await db.connection.findUnique({
    where: { id: connectionId },
    select: { credential: true },
  });
  if (!row) return null;
  const payload = await decryptPayload(row.credential as Buffer, kek);
  return payload?.kind === 'oauth2' ? (payload as OAuth2CredentialPayload) : null;
}

async function persistRefreshedCredential(
  db: ReturnType<typeof getPrismaClient>,
  kek: KekProvider,
  connectionId: string,
  payload: OAuth2CredentialPayload,
): Promise<void> {
  const blob = encryptJson(payload, kek);
  const credentialBytes = new Uint8Array(blob.bytes);

  // Get current latest version
  const latest = await db.connectionVersion.findFirst({
    where: { connectionId },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  const nextVersion = (latest?.version ?? 0) + 1;

  // Update connection + append version
  const conn = await db.connection.findUnique({
    where: { id: connectionId },
    select: { orgId: true },
  });
  if (!conn) return;

  await db.connection.update({
    where: { id: connectionId },
    data: {
      credential: credentialBytes,
      kekVersion: blob.kekVersion,
      status: 'active',
    },
  });
  await db.connectionVersion.create({
    data: {
      orgId: conn.orgId,
      connectionId,
      version: nextVersion,
      credential: credentialBytes,
      kekVersion: blob.kekVersion,
    },
  });
}

async function markConnectionExpired(
  db: ReturnType<typeof getPrismaClient>,
  connectionId: string,
): Promise<void> {
  await db.connection.update({
    where: { id: connectionId },
    data: { status: 'expired' },
  });
}
