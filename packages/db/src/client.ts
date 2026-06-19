/**
 * Lazy PrismaClient singleton. Prisma 7 requires a driver adapter; we use
 * `@prisma/adapter-pg` for PostgreSQL. The connection string is read from
 * DATABASE_URL.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client/client.js';

let _client: PrismaClient | undefined;

export function getPrismaClient(): PrismaClient {
  if (_client === undefined) {
    const url = process.env.DATABASE_URL;
    if (url === undefined || url.length === 0) {
      throw new Error('DATABASE_URL is not set');
    }
    const adapter = new PrismaPg({ connectionString: url });
    _client = new PrismaClient({
      adapter,
      log: process.env.PRISMA_LOG === 'true' ? ['query', 'warn', 'error'] : ['warn', 'error'],
    });
  }
  return _client;
}

/**
 * Close the pooled Postgres connections and drop the singleton. Idempotent —
 * safe to call when no client was ever created. Call on graceful shutdown so
 * in-flight queries finish and server-side connections aren't leaked (Prisma
 * abandons the pool if the process exits without disconnecting).
 */
export async function disconnectPrisma(): Promise<void> {
  if (_client !== undefined) {
    const client = _client;
    _client = undefined;
    await client.$disconnect();
  }
}

export type { PrismaClient } from './generated/client/client.js';
