/**
 * Redis-backed implementation of the engine's flow-scoped `KvStore`.
 *
 * A single Redis client is shared across all runs; each job gets a `KvStore`
 * whose keys are namespaced by `org:<id>:flow:<id>` so cross-run state (poll
 * cursors, dedup caches, throttle counters) is isolated per flow. Values are
 * JSON-encoded. When a run has no flowId, we fall back to run-scoped keys.
 */
import { Redis } from 'ioredis';
import type { KvStore } from '@ncb/sdk';
import type { KvScope } from '@ncb/engine/bullmq';
import type { RedisConnection } from './redis-connection.js';

export interface RedisKvHandle {
  createKv: (scope: KvScope) => KvStore;
  close: () => Promise<void>;
}

export function createRedisKv(connection: RedisConnection): RedisKvHandle {
  // Spread the whole parsed connection so TLS flows through: an Upstash
  // `rediss://` URL yields `tls: {}`, and dropping it here would make the KV
  // client attempt a plaintext connection that Upstash rejects.
  const redis = new Redis({
    ...connection,
    lazyConnect: true,
  });

  // An ioredis client with no 'error' listener throws on connection errors,
  // which surfaces as an uncaughtException and would crash the whole worker.
  // ioredis reconnects on its own; log and let it recover.
  redis.on('error', (err) => {
    console.error('[worker:kv] redis client error', err);
  });

  const createKv = (scope: KvScope): KvStore => {
    const ns = scope.flowId ? `flow:${scope.flowId}` : `run:${scope.runId}`;
    const prefix = `ncbkv:org:${scope.orgId}:${ns}:`;
    return {
      async get<T = unknown>(key: string): Promise<T | null> {
        const raw = await redis.get(prefix + key);
        if (raw === null) return null;
        try {
          return JSON.parse(raw) as T;
        } catch {
          return null;
        }
      },
      async set(key: string, value: unknown, opts?: { ttlSeconds?: number }): Promise<void> {
        const payload = JSON.stringify(value ?? null);
        if (opts?.ttlSeconds && opts.ttlSeconds > 0) {
          await redis.set(prefix + key, payload, 'EX', opts.ttlSeconds);
        } else {
          await redis.set(prefix + key, payload);
        }
      },
      async del(key: string): Promise<void> {
        await redis.del(prefix + key);
      },
    };
  };

  return {
    createKv,
    close: async () => {
      await redis.quit();
    },
  };
}
