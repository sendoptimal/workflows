/**
 * Better Auth Fastify integration.
 *
 *   - Mounts Better Auth's catch-all handler at `/api/auth/*`. We bridge
 *     Fastify ↔ Web Fetch API: build a `Request` from the Fastify req
 *     (re-serialising the parsed JSON body) and pipe the `Response` headers
 *     and body back through the Fastify reply. Going via `auth.handler`
 *     instead of `toNodeHandler` keeps the normal Fastify JSON body parser —
 *     so other routes that DO declare a body schema still work.
 *   - Adds a `preHandler` that resolves the current session (if any) and
 *     decorates `req.session`. Routes that require auth call
 *     `req.requireSession()`.
 *   - When a session has an `activeOrganizationId`, the preHandler enters a
 *     tenant context via `enterTenant()` so downstream `withTenantTx` calls
 *     succeed without further plumbing.
 */
import type { FastifyInstance, FastifyPluginCallback, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { fromNodeHeaders } from 'better-auth/node';
import { getAuth } from '@ncb/auth/server';
import { enterTenant } from '@ncb/db';

type AuthApi = ReturnType<typeof getAuth>['api'];
type SessionResult = Awaited<ReturnType<AuthApi['getSession']>>;

declare module 'fastify' {
  interface FastifyRequest {
    session: SessionResult | null;
    requireSession: () => NonNullable<SessionResult>;
  }
}

const METHODS_WITHOUT_BODY = new Set(['GET', 'HEAD']);

const authPluginImpl: FastifyPluginCallback = (app: FastifyInstance, _opts, done) => {
  const auth = getAuth();
  const baseUrl = process.env.BETTER_AUTH_URL ?? 'http://localhost:4000';

  app.decorateRequest('session', null);
  app.decorateRequest('requireSession', function (this: FastifyRequest) {
    if (!this.session) {
      throw app.httpErrors.unauthorized('Authentication required');
    }
    return this.session;
  });

  app.all('/api/auth/*', async (req, reply) => {
    // Build a Web Fetch Request from the incoming Fastify request. Fastify
    // already parsed JSON for us (or left the body as a string); we serialize
    // back to a string so Better Auth gets the bytes it expects.
    const url = new URL(req.url, baseUrl);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const item of v) headers.append(k, item);
      else headers.set(k, String(v));
    }

    const method = req.method.toUpperCase();
    let body: string | undefined;
    if (!METHODS_WITHOUT_BODY.has(method) && req.body !== undefined && req.body !== null) {
      body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    }

    const fetchReq = new Request(url, { method, headers, body });
    const response: Response = await auth.handler(fetchReq);

    reply.status(response.status);
    response.headers.forEach((value, key) => {
      // Set-Cookie can be multi-valued; Headers.forEach already merges them
      // into a single comma-joined string — use reply.raw to preserve.
      if (key.toLowerCase() === 'set-cookie') {
        reply.raw.setHeader('set-cookie', value.split(/,(?=[^;]+=)/));
      } else {
        reply.header(key, value);
      }
    });
    const text = await response.text();
    return reply.send(text || null);
  });

  app.addHook('preHandler', async (req) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    req.session = session;
    const activeOrgId = (session?.session as { activeOrganizationId?: string | null } | undefined)
      ?.activeOrganizationId;
    if (session && activeOrgId) {
      enterTenant({ orgId: activeOrgId, userId: session.user.id });
    }
  });

  done();
};

export const authPlugin: FastifyPluginCallback = fp(authPluginImpl, { name: 'ncb-auth' });
