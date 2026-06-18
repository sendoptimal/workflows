/**
 * Runs role — boots the unit registry and mounts the engine BullMQ worker
 * that consumes `ncb.runs` jobs. CPU-heavy and bursty; scale this pool
 * independently from triggers.
 *
 * Owns NO trigger-side concerns. Safe to run N replicas behind the same
 * Redis queue; BullMQ partitions jobs across consumers.
 */
import { mountRunWorker } from '@ncb/engine/bullmq';
import type { Worker } from 'bullmq';
import { bootRegistry } from '../registry/index.js';
import { registryResolver } from '../engine/index.js';
import { createConnectionLoader, type ConnectionLoaderConfig } from '../lib/connection-loader.js';
import { createRedisKv } from '../lib/redis-kv.js';
import { createPrismaEventStore } from '../lib/prisma-event-store.js';
import type { RedisConnection } from '../lib/redis-connection.js';

export interface StartRunsRoleOptions {
  connection: RedisConnection;
  /** Logger seam — defaults to `console.warn`. */
  log?: (msg: string) => void;
}

export interface RunsRoleHandle {
  readonly worker: Worker;
  close(): Promise<void>;
}

export async function startRunsRole(opts: StartRunsRoleOptions): Promise<RunsRoleHandle> {
  const log =
    opts.log ??
    ((m): void => {
      console.warn(m);
    });
  const { registry, discovered } = await bootRegistry();
  log(
    `[worker:runs] registry boot: ${String(discovered.length)} pack(s), ${String(registry.listUnits().length)} unit(s)`,
  );
  for (const p of registry.listPacks()) {
    log(`[worker:runs]   - ${p.packageName} (${p.key}@${p.version})`);
  }

  // Build OAuth provider config for token refresh
  const oauthProviders: ConnectionLoaderConfig['oauthProviders'] = new Map();
  for (const { packKey, provider } of registry.listOAuthProviders()) {
    const slug = packKey.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const clientId = process.env[`NCB_OAUTH_${slug}__CLIENT_ID`];
    const clientSecret = process.env[`NCB_OAUTH_${slug}__CLIENT_SECRET`];
    if (clientId && clientSecret) {
      oauthProviders.set(packKey, {
        tokenUrl: provider.tokenUrl,
        clientId,
        clientSecret,
        tokenAuthMethod: provider.tokenAuthMethod ?? 'client_secret_post',
      });
      log(`[worker:runs]   oauth: ${packKey} → refresh enabled`);
    } else {
      log(
        `[worker:runs]   oauth: ${packKey} → no client creds (NCB_OAUTH_${slug}__CLIENT_ID missing)`,
      );
    }
  }

  const connectionLoader = createConnectionLoader({ oauthProviders });
  const kvHandle = createRedisKv(opts.connection);
  const worker = mountRunWorker({
    connection: opts.connection,
    resolver: registryResolver(registry),
    connectionLoader,
    createKv: kvHandle.createKv,
    // Every run persists to the DB event store, scoped to its tenant. A job
    // without a projectId cannot be persisted, so we refuse to run it rather
    // than silently execute against a throwaway in-memory store.
    createEvents: (data) => {
      if (!data.projectId) {
        throw new Error(
          `run ${data.runId} is missing projectId — refusing to execute without a persistent event store`,
        );
      }
      return createPrismaEventStore(data.orgId, {
        projectId: data.projectId,
        flowId: data.flowId ?? '',
        flowVersionId: data.flowVersionId ?? '',
        triggerId: data.triggerId,
        env: data.env ?? data.mode ?? 'live',
        inputPayload: data.triggerInput,
      });
    },
  });
  log(`[worker:runs] engine worker mounted on queue "${worker.name}" (kv enabled)`);
  return {
    worker,
    close: async () => {
      await worker.close();
      await kvHandle.close();
    },
  };
}
