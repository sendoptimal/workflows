/**
 * OAuth2 connection broker routes.
 *
 *   GET  /api/oauth/start         — auth-required; redirects to provider
 *   GET  /oauth/callback/:packKey — public; exchanges code, writes connection
 *
 * The popup-window flow in the UI hits `/start`, follows redirects through
 * the provider, then lands on `/callback`. On success the response is a
 * minimal HTML page that posts a message to `window.opener` and closes.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { enterTenant, withTenantTx } from '@ncb/db';
import { buildRunContext } from '@ncb/engine';
import {
  buildAuthorizeUrl,
  exchangeCode,
  generatePkce,
  generateState,
  type FetchLike,
} from '../modules/oauth/broker.js';
import { upsertConnection } from '../services/connections.js';
import { requirePermission } from '../lib/require-permission.js';

/**
 * Adapter: forwards to the global `fetch`. Routes pass it through to the
 * broker. Tests substitute a stub.
 */
const realFetch: FetchLike = async (url, init) => {
  const res = await fetch(url, init);
  return { status: res.status, text: () => res.text() };
};

export interface OAuthRouteOpts {
  fetchImpl?: FetchLike;
}

export function createOAuthRoutes(opts: OAuthRouteOpts = {}): FastifyPluginAsync {
  const fetchImpl: FetchLike = opts.fetchImpl ?? realFetch;
  const plugin: FastifyPluginAsync = (app) => {
    app.get(
      '/api/oauth/start',
      {
        schema: {
          querystring: z.object({
            packKey: z.string().min(1),
            providerKey: z.string().min(1),
            projectId: z.string().uuid(),
            env: z.enum(['test', 'live']),
            connectionName: z.string().min(1).max(120),
            scopes: z.string().optional(),
          }),
        },
      },
      async (req, reply) => {
        const session = req.requireSession();
        const q = req.query as {
          packKey: string;
          providerKey: string;
          projectId: string;
          env: 'test' | 'live';
          connectionName: string;
          scopes?: string;
        };
        await requirePermission({
          userId: session.user.id,
          projectId: q.projectId,
          minRole: 'editor',
        });
        const provider = app.oauth.providers.get(q.packKey, q.providerKey);
        if (!provider) return reply.notFound('Unknown OAuth provider');
        const client = app.oauth.providers.defaultClient(q.packKey);
        if (!client) {
          return reply.code(412).send({ error: 'No OAuth client configured for pack' });
        }
        const activeOrgId =
          (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ??
          null;
        if (!activeOrgId) return reply.code(412).send({ error: 'No active organization' });

        const state = generateState();
        const pkce = (provider.pkce ?? true) ? generatePkce() : undefined;
        const scopes = q.scopes ? q.scopes.split(/[\s,]+/).filter(Boolean) : provider.scopes;
        const redirectUri = `${app.oauth.callbackBaseUrl}/oauth/callback/${q.packKey}`;

        await app.oauth.state.put({
          state,
          orgId: activeOrgId,
          projectId: q.projectId,
          userId: session.user.id,
          env: q.env,
          packKey: q.packKey,
          providerKey: q.providerKey,
          connectionName: q.connectionName,
          scopes,
          redirectUri,
          codeVerifier: pkce?.verifier,
          createdAt: Date.now(),
        });

        const url = buildAuthorizeUrl({
          provider,
          clientId: client.clientId,
          redirectUri,
          state,
          scopes,
          pkce,
        });
        return reply.redirect(url, 302);
      },
    );

    app.get(
      '/oauth/callback/:packKey',
      {
        schema: {
          params: z.object({ packKey: z.string().min(1) }),
          querystring: z
            .object({
              code: z.string().optional(),
              state: z.string().optional(),
              error: z.string().optional(),
              error_description: z.string().optional(),
            })
            .passthrough(),
        },
      },
      async (req, reply) => {
        const params = req.params as { packKey: string };
        const q = req.query as {
          code?: string;
          state?: string;
          error?: string;
          error_description?: string;
        };
        if (q.error) {
          return reply.code(400).send({ error: q.error, description: q.error_description });
        }
        if (!q.code || !q.state) {
          return reply.code(400).send({ error: 'Missing code or state' });
        }
        const entry = await app.oauth.state.consume(q.state);
        if (!entry) return reply.code(400).send({ error: 'Unknown or expired state' });
        if (entry.packKey !== params.packKey) {
          return reply.code(400).send({ error: 'pack/state mismatch' });
        }
        const provider = app.oauth.providers.get(entry.packKey, entry.providerKey);
        if (!provider) return reply.notFound('Provider no longer registered');
        const client = app.oauth.providers.defaultClient(entry.packKey);
        if (!client) {
          return reply.code(412).send({ error: 'No OAuth client configured for pack' });
        }
        const tokens = await exchangeCode({
          provider,
          client,
          redirectUri: entry.redirectUri,
          code: q.code,
          codeVerifier: entry.codeVerifier,
          fetchImpl,
        });

        // Fetch a human account label (e.g. "Jane Doe (jane@acme.com)") if the
        // provider declares how — shown next to the connection, Zapier-style.
        let accountLabel: string | undefined;
        if (provider.accountLabel) {
          try {
            const safeFetch = buildRunContext({
              runId: 'oauth-account-label',
              stepId: 'oauth-account-label',
              nodeId: 'oauth-account-label',
              attempt: 1,
              mode: 'live',
              inputs: {},
              abortSignal: new AbortController().signal,
            }).fetch;
            const label = await provider.accountLabel({
              accessToken: tokens.accessToken,
              fetch: safeFetch,
              raw: tokens.raw,
            });
            if (typeof label === 'string' && label.trim()) accountLabel = label.trim();
          } catch {
            // Non-fatal — fall back to the user-given name.
          }
        }

        // Tenant context: bootstrap from the state entry (the user was
        // already authorized at /start; the callback itself has no session).
        enterTenant({ orgId: entry.orgId, projectId: entry.projectId, userId: entry.userId });
        const result = await withTenantTx((tx) =>
          upsertConnection(tx, app.oauth.kek, {
            orgId: entry.orgId,
            projectId: entry.projectId,
            env: entry.env,
            packKey: entry.packKey,
            authType: 'oauth2',
            name: entry.connectionName,
            createdBy: entry.userId,
            payload: {
              kind: 'oauth2',
              accessToken: tokens.accessToken,
              refreshToken: tokens.refreshToken,
              expiresAt: tokens.expiresIn ? Math.floor(Date.now() / 1000) + tokens.expiresIn : null,
              scope: tokens.scope,
              raw: tokens.raw,
            },
            metadata: {
              providerKey: entry.providerKey,
              scopes: entry.scopes,
              ...(accountLabel ? { accountLabel } : {}),
            },
          }),
        );

        // Redirect to the web app origin so the popup and opener share the
        // same origin — this ensures window.opener.postMessage works reliably
        // regardless of Cross-Origin-Opener-Policy headers.
        const webOrigin = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
        const successUrl = new URL('/oauth/complete', webOrigin);
        successUrl.searchParams.set('connectionId', result.id);
        successUrl.searchParams.set('packKey', entry.packKey);
        successUrl.searchParams.set('name', entry.connectionName);
        return reply.redirect(successUrl.toString(), 302);
      },
    );
    return Promise.resolve();
  };
  return plugin;
}
