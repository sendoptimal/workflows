import { describe, expect, it } from 'vitest';
import {
  inMemoryOAuthStateStore,
  redisOAuthStateStore,
  type OAuthStateEntry,
  type RedisLike,
} from '../state-store.js';

function entry(
  state: string,
  createdAt: number,
  over: Partial<OAuthStateEntry> = {},
): OAuthStateEntry {
  return {
    state,
    orgId: 'o',
    projectId: 'p',
    userId: 'u',
    env: 'live',
    packKey: 'gmail',
    providerKey: 'oauth2',
    connectionName: 'n',
    scopes: ['x'],
    redirectUri: 'http://localhost/cb',
    createdAt,
    ...over,
  };
}

describe('inMemoryOAuthStateStore', () => {
  it('consume returns then removes the entry', async () => {
    const now = 1000;
    const s = inMemoryOAuthStateStore({ clock: () => now });
    await s.put(entry('a', now));
    expect(await s.size()).toBe(1);
    expect((await s.consume('a'))?.state).toBe('a');
    expect(await s.size()).toBe(0);
    expect(await s.consume('a')).toBeNull();
  });

  it('returns null for unknown state', async () => {
    const s = inMemoryOAuthStateStore();
    expect(await s.consume('missing')).toBeNull();
  });

  it('returns null for expired state', async () => {
    let now = 0;
    const s = inMemoryOAuthStateStore({ clock: () => now, ttlMs: 1000 });
    await s.put(entry('a', 0));
    now = 2000;
    expect(await s.consume('a')).toBeNull();
  });

  it('reap drops only expired entries', async () => {
    let now = 0;
    const s = inMemoryOAuthStateStore({ clock: () => now, ttlMs: 1000 });
    await s.put(entry('a', 0));
    now = 1500;
    await s.put(entry('b', 1500));
    now = 2000;
    expect(await s.reap()).toBe(1);
    expect(await s.size()).toBe(1);
    expect((await s.consume('b'))?.state).toBe('b');
  });
});

/** Minimal in-memory fake of the ioredis subset the store uses. */
function fakeRedis(): RedisLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    set(key, value) {
      store.set(key, value);
      return Promise.resolve('OK');
    },
    getdel(key) {
      const v = store.get(key) ?? null;
      store.delete(key);
      return Promise.resolve(v);
    },
    scan(_cursor, _m, pattern, _c, _count) {
      const prefix = pattern.replace(/\*$/, '');
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix));
      return Promise.resolve(['0', keys]);
    },
  };
}

describe('redisOAuthStateStore', () => {
  it('persists and one-shot consumes (atomic getdel)', async () => {
    const redis = fakeRedis();
    const s = redisOAuthStateStore(redis);
    await s.put(entry('a', 1000));
    expect(await s.size()).toBe(1);
    const got = await s.consume('a');
    expect(got?.state).toBe('a');
    expect(got?.orgId).toBe('o');
    // one-shot: a second consume yields nothing
    expect(await s.consume('a')).toBeNull();
    expect(await s.size()).toBe(0);
  });

  it('namespaces keys under the prefix', async () => {
    const redis = fakeRedis();
    const s = redisOAuthStateStore(redis, { prefix: 'p:' });
    await s.put(entry('z', 1000));
    expect([...redis.store.keys()]).toEqual(['p:z']);
  });

  it('returns null for unknown state', async () => {
    const s = redisOAuthStateStore(fakeRedis());
    expect(await s.consume('missing')).toBeNull();
  });
});
