/**
 * Central Fastify error handler. Maps our typed errors to HTTP status,
 * preserves request-validation 400s, and never leaks internal 5xx detail in
 * production. Full detail is always logged server-side. Without this, a raw
 * Prisma/throw hits Fastify's default handler and can surface internal
 * messages or an inconsistent shape.
 */
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { NcbError } from '@ncb/shared';

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    // Zod/Fastify request validation — keep the descriptive 400.
    if (error.validation) {
      return reply.code(400).send({ error: 'Validation failed', detail: error.message });
    }
    if (error instanceof NcbError) {
      const status = error.statusCode;
      if (status >= 500) request.log.error({ err: error }, 'request failed');
      return reply.code(status).send({ error: error.message, code: error.code });
    }
    // Fastify httpErrors / @fastify/sensible carry their own 4xx statusCode.
    const status = typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (status < 500) {
      return reply.code(status).send({ error: error.message });
    }
    // Genuine server error: log everything, return a scrubbed body in prod.
    request.log.error({ err: error }, 'unhandled error');
    const body =
      process.env.NODE_ENV === 'production'
        ? { error: 'Internal Server Error' }
        : { error: error.message };
    return reply.code(500).send(body);
  });
}
