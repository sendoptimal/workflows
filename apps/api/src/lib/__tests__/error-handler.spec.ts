import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { z } from 'zod';
import { validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { NcbError } from '@ncb/shared';
import { registerErrorHandler } from '../error-handler.js';

class ForbiddenError extends NcbError {
  constructor() {
    super('nope', 'FORBIDDEN', 403);
  }
}

async function buildApp() {
  const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  registerErrorHandler(app);
  app.get('/ncb', () => {
    throw new ForbiddenError();
  });
  app.get('/boom', () => {
    throw new Error('raw internal detail');
  });
  app.post('/validate', { schema: { body: z.object({ n: z.number() }) } }, () => ({ ok: true }));
  await app.ready();
  return app;
}

const origEnv = process.env.NODE_ENV;
afterEach(() => {
  process.env.NODE_ENV = origEnv;
});

describe('registerErrorHandler', () => {
  it('maps NcbError to its statusCode + code', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/ncb' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'nope', code: 'FORBIDDEN' });
    await app.close();
  });

  it('returns descriptive 400 on request validation failure', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'POST', url: '/validate', payload: { n: 'x' } });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: string }>().error).toBe('Validation failed');
    await app.close();
  });

  it('scrubs internal 5xx detail in production', async () => {
    process.env.NODE_ENV = 'production';
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'Internal Server Error' });
    await app.close();
  });

  it('surfaces the message outside production for debugging', async () => {
    process.env.NODE_ENV = 'test';
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json<{ error: string }>().error).toBe('raw internal detail');
    await app.close();
  });
});
