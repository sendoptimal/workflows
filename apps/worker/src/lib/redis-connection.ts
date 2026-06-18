/**
 * Parse a Redis URL into an ioredis/bullmq `ConnectionOptions` object.
 *
 * BullMQ's `ConnectionOptions` doesn't accept a URL string, and we keep two
 * ioredis copies alive (bullmq pulls 5.10, our dep is 5.11) so the Redis
 * class itself is nominally incompatible. Hand-parse instead.
 */
export interface RedisConnection {
  host: string;
  port: number;
  password: string | undefined;
  username: string | undefined;
  db: number;
  maxRetriesPerRequest: null;
  /** Set (to `{}`) for `rediss://` URLs so ioredis/BullMQ connect over TLS (Upstash requires it). */
  tls?: Record<string, never>;
}

export function parseRedisUrl(redisUrl: string): RedisConnection {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    password: url.password || undefined,
    username: url.username || undefined,
    db: url.pathname && url.pathname !== '/' ? Number(url.pathname.slice(1)) : 0,
    maxRetriesPerRequest: null,
    // `rediss://` → TLS. ioredis enables TLS whenever `tls` is present; an empty
    // object uses the hostname for SNI, which is what Upstash needs.
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}
