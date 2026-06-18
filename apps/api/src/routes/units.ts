/**
 * Unit catalog routes.
 *
 *   GET /api/units
 *     Lightweight catalog: every pack + every unit's metadata only. Used to
 *     populate the unit-picker dialog without forcing every JSON schema over
 *     the wire on initial app load.
 *
 *   GET /api/units/:packKey/:packVersion/:unitKey?version=N
 *     Lazy per-unit detail: same metadata plus zod-derived JSON Schema for
 *     the unit's `inputs` and `outputs`. The web SchemaForm fetches this on
 *     demand when a unit is selected, then caches it.
 *
 * Auth required (you must be signed in to browse the catalog) but no project
 * scope check — the catalog is identical for everyone in a single-tenant
 * install.
 */
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { enterTenant, getPrismaClient, withTenantTx } from '@ncb/db';
import { buildRunContext } from '@ncb/engine';
import { encryptJson } from '@ncb/crypto';
import { UnitRegistryError } from '../registry/registry.js';
import { requirePermission } from '../lib/require-permission.js';
import { loadConnectionCredential } from '../services/connections.js';

const UnitParamsSchema = z.object({
  packKey: z.string().min(1),
  packVersion: z.string().min(1),
  unitKey: z.string().min(1),
});

const UnitQuerySchema = z.object({
  version: z.coerce.number().int().positive().optional(),
});

export const unitsRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get('/api/units', (req) => {
    req.requireSession();
    return {
      packs: app.units.listPacks(),
      units: app.units.listUnitsDetailed(),
    };
  });

  app.get('/api/units/:packKey/:packVersion/:unitKey', (req, reply) => {
    req.requireSession();
    const params = UnitParamsSchema.parse(req.params);
    const query = UnitQuerySchema.parse(req.query);

    // Check if this is a trigger first
    const trigger = app.units.getTrigger(params.packKey, params.packVersion, params.unitKey);
    if (trigger) {
      const outputSchema = z.toJSONSchema(trigger.sampleSchema);
      // If the pack has OAuth providers, the trigger needs a connection too
      const oauthProviders = app.units.listOAuthProviders(params.packKey);
      const authSchemes = app.units.listAuthSchemes(params.packKey);
      const auth =
        oauthProviders.length > 0
          ? { type: oauthProviders[0]!.key, required: true }
          : authSchemes.length > 0
            ? { type: authSchemes[0]!.key, required: true }
            : null;
      const triggerInputSchema = trigger.inputs
        ? annotateDynamicOptions(
            annotateExpressions(z.toJSONSchema(trigger.inputs)),
            trigger.loadOptions ? Object.keys(trigger.loadOptions) : [],
          )
        : { type: 'object', properties: {} };
      return reply.send({
        packKey: params.packKey,
        packVersion: params.packVersion,
        packDisplayName: params.packKey,
        unitKey: trigger.key,
        unitVersion: 1,
        displayName: trigger.displayName,
        description: trigger.description,
        category: 'trigger',
        defaultVersion: 1,
        auth,
        iconUrl: trigger.iconUrl,
        inputSchema: triggerInputSchema,
        outputSchema,
        setupEventLabel: trigger.setupEventLabel ?? null,
        triggerType: trigger.type,
      });
    }

    let resolved;
    try {
      resolved = app.units.getUnit(
        params.packKey,
        params.packVersion,
        params.unitKey,
        query.version,
      );
    } catch (err) {
      if (err instanceof UnitRegistryError) {
        return reply.status(404).send({ error: 'NotFound', message: err.message });
      }
      throw err;
    }

    const source = resolved.source;
    const meta = app.units
      .listUnitsDetailed()
      .find(
        (m) =>
          m.packKey === resolved.packKey &&
          m.packVersion === resolved.packVersion &&
          m.unitKey === resolved.unitKey,
      );

    const inputSchema = annotateDynamicOptions(
      annotateExpressions(z.toJSONSchema(resolved.inputs)),
      resolved.loadOptions ? Object.keys(resolved.loadOptions) : [],
    );
    const outputSchema = z.toJSONSchema(resolved.outputs);

    // Resolve the unit's auth ref. Versioned units carry auth per-version;
    // single-version units carry auth on the top-level definition.
    let auth: { type: string; required: boolean } | null = null;
    if ('versions' in source && typeof source.versions === 'object') {
      const impl = source.versions[resolved.unitVersion];
      if (impl?.auth) {
        auth = { type: impl.auth.type, required: impl.auth.required ?? false };
      }
    } else if ('auth' in source && source.auth) {
      auth = { type: source.auth.type, required: source.auth.required ?? false };
    }

    return reply.send({
      packKey: resolved.packKey,
      packVersion: resolved.packVersion,
      packDisplayName: meta?.packDisplayName ?? resolved.packKey,
      unitKey: resolved.unitKey,
      unitVersion: resolved.unitVersion,
      displayName: meta?.displayName ?? resolved.unitKey,
      description: source.description,
      category: meta?.category ?? 'action',
      defaultVersion: meta?.defaultVersion ?? resolved.unitVersion,
      auth,
      iconUrl: meta?.iconUrl,
      inputSchema,
      outputSchema,
      // Unit-declared default execution policy so the builder can show it as the
      // baseline and let a flow author override it per node.
      retry: resolved.retry ?? null,
    });
  });

  // Run a unit field's `loadOptions` to populate a dynamic dropdown in the
  // builder. Uses the chosen connection's decrypted credential. Editor+ on the
  // connection's project.
  app.post(
    '/api/units/:packKey/:packVersion/:unitKey/options',
    {
      schema: {
        params: UnitParamsSchema,
        body: z.object({
          field: z.string().min(1),
          connectionId: z.string().uuid(),
          dependsOn: z.record(z.string(), z.unknown()).optional(),
          version: z.coerce.number().int().positive().optional(),
        }),
      },
    },
    async (req, reply) => {
      const session = req.requireSession();
      const params = UnitParamsSchema.parse(req.params);
      const body = req.body as {
        field: string;
        connectionId: string;
        dependsOn?: Record<string, unknown>;
        version?: number;
      };

      // Check if it's a trigger first (triggers have their own loadOptions)
      const triggerDef = app.units.getTrigger(params.packKey, params.packVersion, params.unitKey);
      const triggerLoader = triggerDef?.loadOptions?.[body.field];

      let loader = triggerLoader;
      if (!loader) {
        let resolved;
        try {
          resolved = app.units.getUnit(
            params.packKey,
            params.packVersion,
            params.unitKey,
            body.version,
          );
        } catch (err) {
          if (err instanceof UnitRegistryError) return reply.notFound(err.message);
          throw err;
        }
        loader = resolved.loadOptions?.[body.field];
      }
      if (!loader) return reply.notFound(`No dynamic options for field "${body.field}"`);

      const conn = await getPrismaClient().connection.findUnique({
        where: { id: body.connectionId },
        select: { orgId: true, projectId: true },
      });
      if (!conn) return reply.notFound('Connection not found');
      await requirePermission({
        userId: session.user.id,
        projectId: conn.projectId,
        minRole: 'editor',
      });
      enterTenant({ orgId: conn.orgId, userId: session.user.id });

      let connection: unknown;
      try {
        connection = await withTenantTx((tx) =>
          loadConnectionCredential(tx, app.oauth.kek, body.connectionId),
        );
      } catch {
        return reply.code(424).send({ error: 'Could not decrypt the connection.' });
      }
      if (connection === null) return reply.code(424).send({ error: 'Connection not found.' });

      // Refresh the OAuth2 token if it is expired or within 60 s of expiry.
      const cred = connection as Record<string, unknown>;
      if (cred.kind === 'oauth2') {
        // expiresAt may be stored as Unix seconds (new) or milliseconds (old connections).
        // Heuristic: timestamps > 1e12 are milliseconds (year ~2001+ in ms), else seconds.
        const rawExpiry = typeof cred.expiresAt === 'number' ? cred.expiresAt : null;
        const expiresAtSeconds =
          rawExpiry === null
            ? null
            : rawExpiry > 1e12
              ? Math.floor(rawExpiry / 1000) // ms → seconds
              : rawExpiry; // already seconds
        const nowSeconds = Math.floor(Date.now() / 1000);
        const needsRefresh = expiresAtSeconds !== null && expiresAtSeconds - nowSeconds < 60;
        const refreshToken = typeof cred.refreshToken === 'string' ? cred.refreshToken : null;
        if (needsRefresh && refreshToken) {
          const provider = app.units.listOAuthProviders(params.packKey)[0];
          const client = app.oauth.providers.defaultClient(params.packKey);
          if (provider && client) {
            try {
              const result = await refreshAccessToken({
                tokenUrl: provider.tokenUrl,
                clientId: client.clientId,
                clientSecret: client.clientSecret,
                refreshToken,
                tokenAuthMethod: provider.tokenAuthMethod ?? 'client_secret_post',
              });
              const newCred = {
                ...cred,
                accessToken: result.accessToken,
                ...(result.refreshToken ? { refreshToken: result.refreshToken } : {}),
                expiresAt: result.expiresIn
                  ? Math.floor(Date.now() / 1000) + result.expiresIn
                  : null,
              };
              // Persist the refreshed token so subsequent calls don't re-refresh.
              const blob = encryptJson(newCred, app.oauth.kek);
              await withTenantTx((tx) =>
                tx.connection.update({
                  where: { id: body.connectionId },
                  data: {
                    credential: new Uint8Array(blob.bytes),
                    kekVersion: blob.kekVersion,
                    status: 'active',
                  },
                }),
              );
              connection = newCred;
            } catch (refreshErr) {
              // Refresh failed — log and fall through with the current token.
              // The worker refresher is authoritative for marking connections expired;
              // we don't do it here to avoid false positives (e.g. transient network errors).
              app.log.warn(
                { err: refreshErr, connectionId: body.connectionId },
                '[options] proactive token refresh failed, proceeding with current token',
              );
            }
          }
        }
      }

      const fetch = buildRunContext({
        runId: 'load-options',
        stepId: 'load-options',
        nodeId: 'load-options',
        attempt: 1,
        mode: 'test',
        inputs: {},
        abortSignal: new AbortController().signal,
      }).fetch;

      try {
        const options = await loader({ connection, fetch, dependsOn: body.dependsOn ?? {} });
        return reply.send({ options });
      } catch (err) {
        return reply
          .code(502)
          .send({
            error: 'loadOptions failed',
            detail: err instanceof Error ? err.message : 'unknown',
          });
      }
    },
  );

  done();
};

/**
 * Mark the given top-level fields with `x-ncb-dynamic-options` so the builder
 * renders a live dropdown (fetched via the options endpoint) instead of a
 * plain input.
 */
function annotateDynamicOptions(schema: unknown, fields: string[]): unknown {
  if (fields.length === 0 || !schema || typeof schema !== 'object') return schema;
  const node = schema as Record<string, unknown>;
  const props = node.properties as Record<string, unknown> | undefined;
  if (!props) return schema;
  for (const f of fields) {
    const field = props[f];
    if (field && typeof field === 'object') {
      (field as Record<string, unknown>)['x-ncb-dynamic-options'] = true;
    }
  }
  return node;
}

/**
 * Minimal OAuth2 token refresh — mirrors the worker's token-refresh.ts but
 * lives in the API so the /options endpoint can refresh before calling loaders.
 */
async function refreshAccessToken(input: {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenAuthMethod: string;
}): Promise<{ accessToken: string; refreshToken: string | null; expiresIn: number | null }> {
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
  });
  if (input.tokenAuthMethod === 'client_secret_basic') {
    headers.authorization = `Basic ${Buffer.from(`${input.clientId}:${input.clientSecret}`).toString('base64')}`;
  } else {
    params.set('client_id', input.clientId);
    params.set('client_secret', input.clientSecret);
  }
  const res = await globalThis.fetch(input.tokenUrl, {
    method: 'POST',
    headers,
    body: params.toString(),
  });
  const text = await res.text();
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Token refresh failed (${String(res.status)}): ${text.slice(0, 300)}`);
  }
  const json = JSON.parse(text) as Record<string, unknown>;
  const accessToken = json.access_token;
  if (typeof accessToken !== 'string') throw new Error('Token refresh: missing access_token');
  return {
    accessToken,
    refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
    expiresIn: typeof json.expires_in === 'number' ? json.expires_in : null,
  };
}

/**
 * Walk a JSON Schema produced by `z.toJSONSchema` and tag string/number/
 * boolean leaves with `x-ncb-expression: true` so the web SchemaForm knows
 * which fields accept `{{ steps.X.output.Y }}` templates. Enum leaves are
 * skipped — those must be picked literally.
 */
function annotateExpressions(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(annotateExpressions);
  const node = schema as Record<string, unknown>;
  if (node.properties && typeof node.properties === 'object') {
    const props = node.properties as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      next[k] = annotateExpressions(v);
    }
    node.properties = next;
  }
  if (node.items) node.items = annotateExpressions(node.items);
  if (Array.isArray(node.anyOf)) node.anyOf = node.anyOf.map(annotateExpressions);
  if (Array.isArray(node.oneOf)) node.oneOf = node.oneOf.map(annotateExpressions);
  if (Array.isArray(node.allOf)) node.allOf = node.allOf.map(annotateExpressions);

  const type = node.type;
  const isLeafType =
    type === 'string' || type === 'number' || type === 'integer' || type === 'boolean';
  const hasEnum = Array.isArray(node.enum);
  // A `z.unknown()` / `z.any()` field serialises to a schema with no `type` and
  // no structural keywords (just `{}`). These are deliberately flexible scalars —
  // a value that may also be a `{{ steps.X.output }}` reference — so treat them
  // as expression-capable too. Otherwise they render as a plain box with no fx
  // button and no way to pull in data from a previous step.
  const isStructural =
    type === 'object' ||
    type === 'array' ||
    node.properties !== undefined ||
    node.items !== undefined ||
    node.additionalProperties !== undefined ||
    Array.isArray(node.anyOf) ||
    Array.isArray(node.oneOf) ||
    Array.isArray(node.allOf);
  const isUntypedLeaf = type === undefined && !isStructural;
  if ((isLeafType || isUntypedLeaf) && !hasEnum) {
    node['x-ncb-expression'] = true;
  }
  return node;
}
