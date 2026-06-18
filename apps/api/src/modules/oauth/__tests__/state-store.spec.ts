import { describe, expect, it } from 'vitest';
import { inMemoryOAuthStateStore, type OAuthStateEntry } from '../state-store.js';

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
  it('consume returns then removes the entry', () => {
    const now = 1000;
    const s = inMemoryOAuthStateStore({ clock: () => now });
    s.put(entry('a', now));
    expect(s.size()).toBe(1);
    expect(s.consume('a')?.state).toBe('a');
    expect(s.size()).toBe(0);
    expect(s.consume('a')).toBeNull();
  });

  it('returns null for unknown state', () => {
    const s = inMemoryOAuthStateStore();
    expect(s.consume('missing')).toBeNull();
  });

  it('returns null for expired state', () => {
    let now = 0;
    const s = inMemoryOAuthStateStore({ clock: () => now, ttlMs: 1000 });
    s.put(entry('a', 0));
    now = 2000;
    expect(s.consume('a')).toBeNull();
  });

  it('reap drops only expired entries', () => {
    let now = 0;
    const s = inMemoryOAuthStateStore({ clock: () => now, ttlMs: 1000 });
    s.put(entry('a', 0));
    now = 1500;
    s.put(entry('b', 1500));
    now = 2000;
    expect(s.reap()).toBe(1);
    expect(s.size()).toBe(1);
    expect(s.consume('b')?.state).toBe('b');
  });
});
