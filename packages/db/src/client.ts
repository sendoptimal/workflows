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

export type { PrismaClient } from './generated/client/client.js';
