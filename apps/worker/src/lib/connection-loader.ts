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
import { refreshOAuth2Token } from './token-refresh.js';

/** Refresh if token expires within this window (5 minutes). */
const REFRESH_THRESHOLD_MS = 5 * 60 * 1000;

export interface ConnectionLoaderConfig {
  /** OAuth provider configs keyed by packKey for refresh. */
  oauthProviders: Map<string, {
    tokenUrl: string;
    clientId: string;
    clientSecret: string;
    tokenAuthMethod: 'client_secret_post' | 'client_secret_basic';
  }>;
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

  return async (connectionId: string): Promise<unknown | null> => {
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
          try {
            const refreshed = await refreshOAuth2Token({
              tokenUrl: providerConfig.tokenUrl,
              clientId: providerConfig.clientId,
              clientSecret: providerConfig.clientSecret,
              refreshToken: oauth.refreshToken,
              tokenAuthMethod: providerConfig.tokenAuthMethod,
            });

            // Build updated credential
            const updatedPayload: OAuth2CredentialPayload = {
              kind: 'oauth2',
              accessToken: refreshed.accessToken,
              refreshToken: refreshed.refreshToken ?? oauth.refreshToken,
              expiresAt: refreshed.expiresIn
                ? Math.floor(Date.now() / 1000) + refreshed.expiresIn
                : oauth.expiresAt,
              scope: oauth.scope,
              raw: { ...oauth.raw, access_token: refreshed.accessToken },
            };

            // Persist refreshed tokens
            await persistRefreshedCredential(db, kek, connectionId, updatedPayload);

            console.warn(
              `[connection-loader] Refreshed OAuth token for connection ${connectionId} (pack=${row.packKey})`,
            );

            return {
              accessToken: updatedPayload.accessToken,
              refreshToken: updatedPayload.refreshToken,
              expiresAt: updatedPayload.expiresAt,
              scope: updatedPayload.scope,
              raw: updatedPayload.raw,
            };
          } catch (err) {
            // Refresh failed — mark connection as expired
            console.error(
              `[connection-loader] Token refresh failed for ${connectionId}: ${err instanceof Error ? err.message : String(err)}`,
            );
            await markConnectionExpired(db, connectionId);

            throw new Error(
              `OAuth token expired and refresh failed for connection ${connectionId}. ` +
              `The connection has been marked as expired — re-authorize in the flow editor.`,
            );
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

      return {
        accessToken: oauth.accessToken,
        refreshToken: oauth.refreshToken,
        expiresAt: oauth.expiresAt,
        scope: oauth.scope,
        raw: oauth.raw,
      };
    }

    // Non-OAuth: return fields directly
    if ('fields' in payload) {
      return payload.fields;
    }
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
