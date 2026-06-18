/**
 * OAuth plugin — registers an OAuth2 provider registry, state store, and
 * KEK provider on the Fastify instance for routes + services to consume.
 *
 * KEK: loaded from `NCB_KEK` env (base64 32 bytes). In test/dev without
 * `NCB_KEK`, generates an ephemeral key and logs a warning; routes that
 * write credentials still work but the data won't survive a restart.
 */
import type { FastifyInstance, FastifyPluginCallback } from 'fastify';
import fp from 'fastify-plugin';
import { generateKek, loadKekFromEnv, staticKekProvider, type KekProvider } from '@ncb/crypto';
import { inMemoryOAuthStateStore, type OAuthStateStore } from './state-store.js';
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
  } else {
    app.log.warn('[oauth] NCB_KEK unset — using ephemeral KEK (credentials lost on restart)');
    kek = staticKekProvider(generateKek(), 1);
  }
  const services: OAuthServices = {
    providers: createOAuth2ProviderRegistry(),
    state: inMemoryOAuthStateStore(),
    kek,
    callbackBaseUrl:
      process.env.NCB_PUBLIC_BASE_URL ?? `http://localhost:${String(process.env.API_PORT ?? 4000)}`,
  };
  app.decorate('oauth', services);
  done();
};

export const oauthPlugin: FastifyPluginCallback = fp(oauthPluginImpl, { name: 'ncb-oauth' });
