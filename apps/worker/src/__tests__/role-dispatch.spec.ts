import { describe, expect, it } from 'vitest';
import { parseWorkerRole } from '../lib/worker-role.js';
import { parseRedisUrl } from '../lib/redis-connection.js';

describe('parseWorkerRole', () => {
  it('defaults to "all" when unset or empty', () => {
    expect(parseWorkerRole(undefined)).toBe('all');
    expect(parseWorkerRole('')).toBe('all');
  });

  it('accepts runs / triggers / all (case-insensitive)', () => {
    expect(parseWorkerRole('runs')).toBe('runs');
    expect(parseWorkerRole('RUNS')).toBe('runs');
    expect(parseWorkerRole('Triggers')).toBe('triggers');
    expect(parseWorkerRole('all')).toBe('all');
  });

  it('throws on unknown values', () => {
    expect(() => parseWorkerRole('engine')).toThrow(/Unknown NCB_WORKER_ROLE/);
  });
});

describe('parseRedisUrl', () => {
  it('extracts host, port, db, credentials', () => {
    const c = parseRedisUrl('redis://user:pass@redis.internal:6380/3');
    expect(c.host).toBe('redis.internal');
    expect(c.port).toBe(6380);
    expect(c.username).toBe('user');
    expect(c.password).toBe('pass');
    expect(c.db).toBe(3);
    expect(c.maxRetriesPerRequest).toBeNull();
  });

  it('defaults port to 6379 and db to 0 when omitted', () => {
    const c = parseRedisUrl('redis://localhost');
    expect(c.port).toBe(6379);
    expect(c.db).toBe(0);
    expect(c.password).toBeUndefined();
    expect(c.username).toBeUndefined();
  });
});
