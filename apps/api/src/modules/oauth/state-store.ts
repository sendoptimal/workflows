/**
 * In-memory OAuth `state` store. Holds the per-flow secrets (PKCE verifier,
 * caller identity, target connection metadata) between `/api/oauth/start`
 * and `/oauth/callback/:packKey`. Each entry has a short TTL.
 *
 * Production swap: a Redis-backed implementation with the same interface.
 * Single-process is correct for dev + tests.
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
  put(entry: OAuthStateEntry): void;
  /** Returns and removes the entry (one-shot). */
  consume(state: string): OAuthStateEntry | null;
  /** Drop expired entries; called opportunistically. */
  reap(now?: number): number;
  size(): number;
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
    },
    consume(state) {
      const entry = map.get(state);
      if (!entry) return null;
      map.delete(state);
      if (clock() - entry.createdAt > ttl) return null;
      return entry;
    },
    reap(now = clock()) {
      let dropped = 0;
      for (const [k, v] of map) {
        if (now - v.createdAt > ttl) {
          map.delete(k);
          dropped += 1;
        }
      }
      return dropped;
    },
    size: () => map.size,
  };
}
