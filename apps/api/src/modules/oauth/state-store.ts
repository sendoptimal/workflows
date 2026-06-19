/**
 * OAuth `state` store. Holds the per-flow secrets (PKCE verifier, caller
 * identity, target connection metadata) between `/api/oauth/start` and
 * `/oauth/callback/:packKey`. Each entry is one-shot with a short TTL.
 *
 * Two implementations behind one async interface:
 *  - {@link redisOAuthStateStore} — REQUIRED for any multi-instance deploy
 *    (Lambda/ECS with >1 replica). `/start` and `/callback` routinely land on
 *    different containers, so the state MUST live in shared storage or every
 *    real OAuth completion fails with "Unknown or expired state".
 *  - {@link inMemoryOAuthStateStore} — single-process; correct for dev + tests.
 *
 * The interface is async so the Redis impl fits without leaking its transport.
 */
export interface OAuthStateEntry {
  state: string;
  orgId: string;
  projectId: string;
  userId: string;
  env: 'test' | 'live';
  packKey: string;
  providerKey: string;
  /** Connection display name to create on success. */
  connectionName: string;
  scopes: readonly string[];
  redirectUri: string;
  codeVerifier?: string;
  createdAt: number;
}

export interface OAuthStateStore {
  put(entry: OAuthStateEntry): Promise<void>;
  /** Returns and removes the entry (one-shot). */
  consume(state: string): Promise<OAuthStateEntry | null>;
  /** Drop expired entries; called opportunistically. */
  reap(now?: number): Promise<number>;
  size(): Promise<number>;
}

export interface InMemoryStateStoreOpts {
  /** Default 10 minutes. */
  ttlMs?: number;
  /** Test seam. */
  clock?: () => number;
}

export function inMemoryOAuthStateStore(opts: InMemoryStateStoreOpts = {}): OAuthStateStore {
  const ttl = opts.ttlMs ?? 10 * 60 * 1000;
  const clock = opts.clock ?? (() => Date.now());
  const map = new Map<string, OAuthStateEntry>();
  return {
    put(entry) {
      map.set(entry.state, entry);
      return Promise.resolve();
    },
    consume(state) {
      const entry = map.get(state);
      if (!entry) return Promise.resolve(null);
      map.delete(state);
      if (clock() - entry.createdAt > ttl) return Promise.resolve(null);
      return Promise.resolve(entry);
    },
    reap(now = clock()) {
      let dropped = 0;
      for (const [k, v] of map) {
        if (now - v.createdAt > ttl) {
          map.delete(k);
          dropped += 1;
        }
      }
      return Promise.resolve(dropped);
    },
    size: () => Promise.resolve(map.size),
  };
}

/**
 * Minimal subset of an ioredis client this store needs. Declared structurally
 * so the store doesn't take a hard dependency on the ioredis type.
 */
export interface RedisLike {
  set(key: string, value: string, mode: 'PX', ttlMs: number): Promise<unknown>;
  /** Atomic GET+DEL — one-shot consume in a single round-trip. */
  getdel(key: string): Promise<string | null>;
  scan(
    cursor: string,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number,
  ): Promise<[string, string[]]>;
}

export interface RedisStateStoreOpts {
  /** Default 10 minutes. */
  ttlMs?: number;
  /** Key namespace; default `oauth:state:`. */
  prefix?: string;
}

export function redisOAuthStateStore(
  redis: RedisLike,
  opts: RedisStateStoreOpts = {},
): OAuthStateStore {
  const ttl = opts.ttlMs ?? 10 * 60 * 1000;
  const prefix = opts.prefix ?? 'oauth:state:';
  const key = (state: string): string => `${prefix}${state}`;
  return {
    async put(entry) {
      // Redis enforces the TTL itself, so expired entries simply vanish — no
      // reaper needed and no chance of a stale entry surviving a restart.
      await redis.set(key(entry.state), JSON.stringify(entry), 'PX', ttl);
    },
    async consume(state) {
      const raw = await redis.getdel(key(state));
      if (!raw) return null;
      try {
        return JSON.parse(raw) as OAuthStateEntry;
      } catch {
        return null;
      }
    },
    // Redis expires entries on its own; reap is a no-op for parity.
    reap: () => Promise.resolve(0),
    async size() {
      let cursor = '0';
      let total = 0;
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
        cursor = next;
        total += keys.length;
      } while (cursor !== '0');
      return total;
    },
  };
}
