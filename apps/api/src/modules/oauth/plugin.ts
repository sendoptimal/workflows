/**
 * OAuth plugin — registers an OAuth2 provider registry, state store, and
 * KEK provider on the Fastify instance for routes + services to consume.
 *
 * KEK: loaded from `NCB_KEK` env (base64 32 bytes). In production a missing
 * `NCB_KEK` is FATAL — an ephemeral key would make every credential written
 * undecryptable after the next container recycle. In dev/test we fall back to
 * an ephemeral key with a warning.
 *
 * State store: Redis-backed when `REDIS_URL` is set (required for multi-instance
 * deploys where /start and /callback hit different containers); in-memory
 * otherwise (dev/test only).
 */
import type { FastifyInstance, FastifyPluginCallback } from 'fastify';
import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import { generateKek, loadKekFromEnv, staticKekProvider, type KekProvider } from '@ncb/crypto';
import { isProduction } from '@ncb/shared';
import { parseRedisUrl } from '@ncb/engine/bullmq';
import {
  inMemoryOAuthStateStore,
  redisOAuthStateStore,
  type OAuthStateStore,
} from './state-store.js';
import { createOAuth2ProviderRegistry, type OAuth2ProviderRegistry } from './provider-registry.js';

export interface OAuthServices {
  readonly providers: OAuth2ProviderRegistry;
  readonly state: OAuthStateStore;
  readonly kek: KekProvider;
  /** Redirect URI exposed back to OAuth providers. */
  readonly callbackBaseUrl: string;
}

declare module 'fastify' {
  interface FastifyInstance {
    oauth: OAuthServices;
  }
}

const oauthPluginImpl: FastifyPluginCallback = (app: FastifyInstance, _opts, done) => {
  const envKek = loadKekFromEnv();
  let kek: KekProvider;
  if (envKek) {
    kek = staticKekProvider(envKek, 1);
  } else if (isProduction()) {
    // Fail closed: an ephemeral KEK in production silently corrupts every
    // credential written (undecryptable after the next container recycle).
    done(new Error('[oauth] NCB_KEK is required in production but is unset'));
    return;
  } else {
    app.log.warn('[oauth] NCB_KEK unset — using ephemeral KEK (credentials lost on restart)');
    kek = staticKekProvider(generateKek(), 1);
  }

  // State store: Redis when configured (the only correct choice for >1 replica),
  // in-memory otherwise. A multi-instance prod deploy without REDIS_URL would
  // break every OAuth completion, so warn loudly in that case.
  const redisUrl = process.env.REDIS_URL;
  let state: OAuthStateStore;
  let redisClient: Redis | undefined;
  if (redisUrl) {
    redisClient = new Redis(parseRedisUrl(redisUrl));
    redisClient.on('error', (err: unknown) => {
      app.log.error({ err }, '[oauth] state-store Redis error');
    });
    state = redisOAuthStateStore(redisClient);
  } else {
    if (isProduction()) {
      app.log.warn(
        '[oauth] REDIS_URL unset in production — OAuth state is in-memory and will fail across replicas',
      );
    }
    state = inMemoryOAuthStateStore();
  }

  const services: OAuthServices = {
    providers: createOAuth2ProviderRegistry(),
    state,
    kek,
    callbackBaseUrl:
      process.env.NCB_PUBLIC_BASE_URL ?? `http://localhost:${String(process.env.API_PORT ?? 4000)}`,
  };
  app.decorate('oauth', services);
  if (redisClient) {
    app.addHook('onClose', async () => {
      await redisClient.quit();
    });
  }
  done();
};

export const oauthPlugin: FastifyPluginCallback = fp(oauthPluginImpl, { name: 'ncb-oauth' });
