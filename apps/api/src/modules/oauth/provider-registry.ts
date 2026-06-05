/**
 * Lookup table from `(packKey, providerKey)` to an OAuth2 provider
 * definition + its client credentials.
 *
 * Two registration paths:
 *   1. Pack-declared providers (via `defineOAuth2Provider`) — registered at
 *      api boot from the unit registry. NOT wired yet (the api doesn't boot
 *      a UnitRegistry; that lands when the api needs the registry for other
 *      reasons). For now, `registerProvider` is called explicitly.
 *   2. Platform-default client credentials — read from env var per pack:
 *      `NCB_OAUTH_<PACK>__CLIENT_ID` / `..._CLIENT_SECRET`. Per-org BYO
 *      client overrides come from the `OAuthClient` table (deferred).
 */
import type { OAuth2ProviderDefinition } from '@ncb/sdk';
import type { OAuth2ClientCreds } from './broker.js';

export interface RegisteredProvider {
  packKey: string;
  provider: OAuth2ProviderDefinition;
}

export interface OAuth2ProviderRegistry {
  register(packKey: string, provider: OAuth2ProviderDefinition): void;
  get(packKey: string, providerKey: string): OAuth2ProviderDefinition | null;
  list(): readonly RegisteredProvider[];
  /** Resolves platform-default client creds for a pack. Returns null if missing. */
  defaultClient(packKey: string): OAuth2ClientCreds | null;
}

export interface CreateRegistryOpts {
  /** Override env lookup (tests). */
  env?: NodeJS.ProcessEnv;
}

export function createOAuth2ProviderRegistry(
  opts: CreateRegistryOpts = {},
): OAuth2ProviderRegistry {
  const env = opts.env ?? process.env;
  const byKey = new Map<string, OAuth2ProviderDefinition>();
  const order: RegisteredProvider[] = [];
  return {
    register(packKey, provider) {
      const k = compositeKey(packKey, provider.key);
      if (!byKey.has(k)) order.push({ packKey, provider });
      byKey.set(k, provider);
    },
    get(packKey, providerKey) {
      return byKey.get(compositeKey(packKey, providerKey)) ?? null;
    },
    list: () => order.slice(),
    defaultClient(packKey) {
      const slug = packKey.toUpperCase().replace(/[^A-Z0-9]/g, '_');
      const id = env[`NCB_OAUTH_${slug}__CLIENT_ID`];
      const secret = env[`NCB_OAUTH_${slug}__CLIENT_SECRET`];
      if (!id || !secret) return null;
      return { clientId: id, clientSecret: secret };
    },
  };
}

function compositeKey(packKey: string, providerKey: string): string {
  return `${packKey}::${providerKey}`;
}
