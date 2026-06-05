/**
 * Connections REST API.
 *
 * Owns the user-facing CRUD for credentials a user binds to a flow step.
 * OAuth2 acquisition lives in `routes/oauth.ts` (popup-window dance);
 * non-OAuth schemes (API key, basic, custom header, HMAC, SigV4) are
 * created directly through this route by POSTing the fields the pack's
 * `AuthSchemeDefinition` declares.
 *
 *   GET    /api/connections?projectId&env&packKey?
 *   GET    /api/connections/:id
 *   POST   /api/connections
 *   DELETE /api/connections/:id
 *   GET    /api/connections/auth/:packKey   — list available auth schemes
 *                                              + OAuth providers as JSON
 *                                              Schemas (drives the modal).
 *
 * RLS enforces tenant isolation at the row level; permissions are checked
 * via `requirePermission` (editor+).
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { enterTenant, getPrismaClient, withTenantTx } from '@ncb/db';
import { requirePermission } from '../lib/require-permission.js';
import {
  upsertConnection,
  type CredentialPayload,
} from '../services/connections.js';

const ListQuerySchema = z.object({
  projectId: z.string().uuid(),
  env: z.enum(['test', 'live']),
  packKey: z.string().min(1).optional(),
});

const CreateBodySchema = z.object({
  projectId: z.string().uuid(),
  env: z.enum(['test', 'live']),
  packKey: z.string().min(1),
  authSchemeKey: z.string().min(1),
  name: z.string().min(1).max(120),
  fields: z.record(z.string(), z.unknown()),
});

const IdParamsSchema = z.object({
  id: z.string().uuid(),
});

const PackParamsSchema = z.object({
  packKey: z.string().min(1),
});

const PackQuerySchema = z.object({
  projectId: z.string().uuid(),
});

export const connectionsRoutes: FastifyPluginAsync = (app) => {
  app.get(
    '/api/connections',
    { schema: { querystring: ListQuerySchema } },
    async (req) => {
      const session = req.requireSession();
      const q = req.query as z.infer<typeof ListQuerySchema>;
      await requirePermission({
        userId: session.user.id,
        projectId: q.projectId,
        minRole: 'viewer',
      });
      const activeOrgId =
        (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
      if (!activeOrgId) {
        return { connections: [] };
      }
      enterTenant({ orgId: activeOrgId, projectId: q.projectId, userId: session.user.id });
      const prisma = getPrismaClient();
      const rows = await prisma.connection.findMany({
        where: {
          orgId: activeOrgId,
          projectId: q.projectId,
          env: q.env,
          ...(q.packKey ? { packKey: q.packKey } : {}),
        },
        select: {
          id: true,
          packKey: true,
          authType: true,
          name: true,
          status: true,
          metadata: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: 'desc' },
      });
      return { connections: rows };
    },
  );

  app.get(
    '/api/connections/:id',
    { schema: { params: IdParamsSchema } },
    async (req, reply) => {
      const session = req.requireSession();
      const { id } = req.params as z.infer<typeof IdParamsSchema>;
      const activeOrgId =
        (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
      if (!activeOrgId) return reply.notFound('Connection not found');
      enterTenant({ orgId: activeOrgId, userId: session.user.id });
      const prisma = getPrismaClient();
      const row = await prisma.connection.findUnique({
        where: { id },
        select: {
          id: true,
          projectId: true,
          env: true,
          packKey: true,
          authType: true,
          name: true,
          status: true,
          metadata: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      if (!row) return reply.notFound('Connection not found');
      await requirePermission({
        userId: session.user.id,
        projectId: row.projectId,
        minRole: 'viewer',
      });
      return row;
    },
  );

  app.post(
    '/api/connections',
    { schema: { body: CreateBodySchema } },
    async (req, reply) => {
      const session = req.requireSession();
      const body = req.body as z.infer<typeof CreateBodySchema>;
      await requirePermission({
        userId: session.user.id,
        projectId: body.projectId,
        minRole: 'editor',
      });
      const activeOrgId =
        (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
      if (!activeOrgId) return reply.code(412).send({ error: 'No active organization' });

      const scheme = app.units.getAuthScheme(body.packKey, body.authSchemeKey);
      if (!scheme) {
        return reply.notFound(
          `Auth scheme "${body.authSchemeKey}" not declared by pack "${body.packKey}"`,
        );
      }
      const parsed = scheme.fields.safeParse(body.fields);
      if (!parsed.success) {
        return reply.badRequest(`Invalid fields: ${JSON.stringify(parsed.error.issues)}`);
      }

      const payload = {
        kind: scheme.type,
        fields: parsed.data as Record<string, unknown>,
      } as CredentialPayload;

      enterTenant({ orgId: activeOrgId, projectId: body.projectId, userId: session.user.id });
      const result = await withTenantTx((tx) =>
        upsertConnection(tx, app.oauth.kek, {
          orgId: activeOrgId,
          projectId: body.projectId,
          env: body.env,
          packKey: body.packKey,
          authType: scheme.type,
          name: body.name,
          createdBy: session.user.id,
          payload,
          metadata: { authSchemeKey: scheme.key },
        }),
      );
      return reply.send({ id: result.id, version: result.version });
    },
  );

  app.delete(
    '/api/connections/:id',
    { schema: { params: IdParamsSchema } },
    async (req, reply) => {
      const session = req.requireSession();
      const { id } = req.params as z.infer<typeof IdParamsSchema>;
      const activeOrgId =
        (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
      if (!activeOrgId) return reply.notFound('Connection not found');
      enterTenant({ orgId: activeOrgId, userId: session.user.id });
      const prisma = getPrismaClient();
      const row = await prisma.connection.findUnique({
        where: { id },
        select: { id: true, projectId: true },
      });
      if (!row) return reply.notFound('Connection not found');
      await requirePermission({
        userId: session.user.id,
        projectId: row.projectId,
        minRole: 'editor',
      });
      await withTenantTx((tx) => tx.connection.delete({ where: { id } }));
      return reply.code(204).send();
    },
  );

  /**
   * PATCH /api/connections/:id — update connection name or status.
   * Used by the frontend to show "Reconnect" which triggers OAuth re-auth
   * and then PATCHes status back to 'active'.
   */
  app.patch(
    '/api/connections/:id',
    { schema: { params: IdParamsSchema } },
    async (req, reply) => {
      const session = req.requireSession();
      const { id } = req.params as z.infer<typeof IdParamsSchema>;
      const body = z.object({
        name: z.string().min(1).max(120).optional(),
        status: z.enum(['active', 'expired']).optional(),
      }).parse(req.body);
      const activeOrgId =
        (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
      if (!activeOrgId) return reply.notFound('Connection not found');
      enterTenant({ orgId: activeOrgId, userId: session.user.id });
      const prisma = getPrismaClient();
      const row = await prisma.connection.findUnique({
        where: { id },
        select: { id: true, projectId: true },
      });
      if (!row) return reply.notFound('Connection not found');
      await requirePermission({
        userId: session.user.id,
        projectId: row.projectId,
        minRole: 'editor',
      });
      const data: Record<string, unknown> = {};
      if (body.name) data.name = body.name;
      if (body.status) data.status = body.status;
      if (Object.keys(data).length === 0) return reply.badRequest('Nothing to update');
      await withTenantTx((tx) => tx.connection.update({ where: { id }, data }));
      return { ok: true };
    },
  );

  /**
   * Lists everything the connection-create modal needs to render for a pack:
   * OAuth providers (with their key + displayName + scopes) and non-OAuth
   * auth schemes (with their `fields` rendered as JSON Schema so the UI
   * SchemaForm can display them).
   */
  app.get(
    '/api/connections/auth/:packKey',
    { schema: { params: PackParamsSchema, querystring: PackQuerySchema } },
    async (req) => {
      const session = req.requireSession();
      const { packKey } = req.params as z.infer<typeof PackParamsSchema>;
      const q = req.query as z.infer<typeof PackQuerySchema>;
      await requirePermission({
        userId: session.user.id,
        projectId: q.projectId,
        minRole: 'viewer',
      });
      const oauthProviders = app.units.listOAuthProviders(packKey).map((p) => ({
        key: p.key,
        displayName: p.displayName,
        scopes: p.scopes,
      }));
      const authSchemes = app.units.listAuthSchemes(packKey).map((s) => ({
        key: s.key,
        displayName: s.displayName,
        type: s.type,
        description: s.description,
        fieldsSchema: z.toJSONSchema(s.fields),
      }));
      return { packKey, oauthProviders, authSchemes };
    },
  );

  return Promise.resolve();
};
