/**
 * Redis connection parsing.
 *
 * The canonical parser lives in `@ncb/engine/bullmq` so the API producer and
 * the worker share one implementation. Re-exported here to preserve the
 * worker's existing `./lib/redis-connection.js` import path.
 */
export { parseRedisUrl, type RedisConnection } from '@ncb/engine/bullmq';
