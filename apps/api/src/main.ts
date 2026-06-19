// apps/api — Phase 0 Fastify bootstrap.
// Phase 3 will register route plugins for: auth (mounts Better Auth at
// /api/auth/*), orgs, projects, environments, flows, flow-versions,
// connections, runs, triggers, units, audit, webhooks, exports,
// hooks (/hooks/:triggerId), surveys (public render + response submission).

import Fastify from 'fastify';
import { assertRequiredEnv, API_REQUIRED_ENV } from '@ncb/shared';
import sensible from '@fastify/sensible';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  serializerCompiler,
  validatorCompiler,
  jsonSchemaTransform,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';

import { registerErrorHandler } from './lib/error-handler.js';
import { authPlugin } from './plugins/auth.js';
import { enginePlugin } from './plugins/engine.js';
import { unitsPlugin } from './plugins/units.js';
import { oauthPlugin } from './modules/oauth/plugin.js';
import { meRoutes } from './routes/me.js';
import { hooksRoutes } from './routes/hooks.js';
import { flowRunRoutes } from './routes/flow-runs.js';
import { flowRunHistoryRoutes } from './routes/flow-run-history.js';
import { flowNodeTestRoutes } from './routes/flow-node-test.js';
import { flowTestRunInlineRoutes } from './routes/flow-test-run-inline.js';
import { flowTestSamplesRoutes } from './routes/flow-test-samples.js';
import { createOAuthRoutes } from './routes/oauth.js';
import { connectionsRoutes } from './routes/connections.js';
import { unitsRoutes } from './routes/units.js';
import { bootstrapRoutes } from './routes/bootstrap.js';
import { projectsRoutes } from './routes/projects.js';
import { projectMembersRoutes } from './routes/project-members.js';
import { flowsRoutes } from './routes/flows.js';

const PORT = Number(process.env.API_PORT ?? 4000);
const HOST = process.env.API_HOST ?? '0.0.0.0';

async function build() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
      ...(process.env.NODE_ENV !== 'production' ? { transport: { target: 'pino-pretty' } } : {}),
    },
    trustProxy: true,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  registerErrorHandler(app);

  await app.register(sensible);
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: true, credentials: true });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    // The session endpoint is polled by the client (Better Auth's useSession),
    // so a normal page-load burst must never 429 it — a false 429 makes a valid
    // session look invalid and can trigger a redirect loop. Auth WRITE endpoints
    // (sign-in/up) keep their limit; Better Auth also rate-limits those itself.
    allowList: (req) => (req.url.split('?')[0] ?? '').endsWith('/api/auth/get-session'),
  });

  await app.register(swagger, {
    openapi: {
      info: { title: 'NCB API', version: '0.0.0' },
      servers: [{ url: `http://localhost:${String(PORT)}` }],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  await app.register(authPlugin);
  await app.register(enginePlugin);
  await app.register(unitsPlugin);
  await app.register(oauthPlugin);

  // Bridge: register pack-declared OAuth providers into the OAuth provider registry
  for (const pack of app.units.listPacks()) {
    for (const provider of app.units.listOAuthProviders(pack.key)) {
      app.oauth.providers.register(pack.key, provider);
    }
  }

  await app.register(meRoutes);
  await app.register(hooksRoutes);
  await app.register(flowRunRoutes);
  await app.register(flowRunHistoryRoutes);
  await app.register(flowNodeTestRoutes);
  await app.register(flowTestRunInlineRoutes);
  await app.register(flowTestSamplesRoutes);
  await app.register(createOAuthRoutes());
  await app.register(connectionsRoutes);
  await app.register(unitsRoutes);
  await app.register(bootstrapRoutes);
  await app.register(projectsRoutes);
  await app.register(projectMembersRoutes);
  await app.register(flowsRoutes);

  app.get('/healthz', () => ({ status: 'ok' as const }));

  return app;
}

async function main() {
  // Fail loudly in production if critical config is missing (Redis/DB/KEK),
  // instead of booting an API that silently drops every run or writes
  // credentials under an ephemeral key. In dev these only warn.
  const missing = assertRequiredEnv(API_REQUIRED_ENV, { service: 'api' });
  for (const m of missing) console.warn(`[api] missing env: ${m}`);
  const app = await build();
  await app.listen({ port: PORT, host: HOST });
}

void main().catch((err: unknown) => {
  console.error('[api] failed to start', err);
  process.exit(1);
});
