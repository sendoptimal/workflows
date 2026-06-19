import { describe, expect, it } from 'vitest';
import { parseWorkerRole, roleNeedsKeepAlive } from '../lib/worker-role.js';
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

describe('roleNeedsKeepAlive', () => {
  it('is true only for the cron-only refresher role', () => {
    // refresher mounts no BullMQ worker, so its unref'd cron timers would let
    // the event loop drain — it needs an explicit heartbeat.
    expect(roleNeedsKeepAlive('refresher')).toBe(true);
  });

  it("is false for roles backed by a BullMQ worker (ref'd Redis socket)", () => {
    expect(roleNeedsKeepAlive('runs')).toBe(false);
    expect(roleNeedsKeepAlive('triggers')).toBe(false);
    expect(roleNeedsKeepAlive('poller')).toBe(false);
    expect(roleNeedsKeepAlive('all')).toBe(false);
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

  it('enables TLS for rediss:// (Upstash) and leaves redis:// plaintext', () => {
    const secure = parseRedisUrl('rediss://default:tok@native-firefly-111762.upstash.io:6379');
    expect(secure.tls).toEqual({});
    expect(secure.host).toBe('native-firefly-111762.upstash.io');
    expect(secure.password).toBe('tok');

    const plain = parseRedisUrl('redis://localhost:6379');
    expect(plain.tls).toBeUndefined();
  });
});
