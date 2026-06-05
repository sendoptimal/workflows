/**
 * Generic webhook lifecycle orchestration.
 *
 * The PACK declares everything provider-specific (`register`/`unregister`/
 * `verify` on its webhook trigger). This service is the provider-agnostic glue:
 *   - on deploy  → `reconcileWebhookTriggers`: ensure exactly one live provider
 *                  subscription per webhook-triggered flow+env, calling the
 *                  pack's `register()` and persisting the returned id + signing
 *                  key (encrypted) so we can later delete + verify.
 *   - on undeploy/disable → `teardownWebhookTriggers`: call the pack's
 *                  `unregister()` then drop the trigger row (no dead traffic).
 *   - on ingress → `verifyInboundWebhook`: call the pack's `verify()` with the
 *                  decrypted signing key (accept if the pack declares none).
 *
 * External HTTP (register/unregister) happens OUTSIDE any DB transaction.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { enterTenant, withTenantTx } from '@ncb/db';
import { encryptJson, decryptJson } from '@ncb/crypto';
import { buildRunContext, type FlowGraph, type FlowNode } from '@ncb/engine';
import type { SafeFetch, WebhookTriggerDefinition } from '@ncb/sdk';
import { loadConnectionCredential } from './connections.js';

export interface ReconcileArgs {
  app: FastifyInstance;
  orgId: string;
  projectId: string;
  flowId: string;
  env: 'test' | 'live';
  graph: FlowGraph;
}

export interface ReconcileResult {
  status: 'ok' | 'no-webhook' | 'error';
  message?: string;
  callbackUrl?: string;
}

interface TriggerRow {
  id: string;
  status: string;
  publicId: string | null;
  packKey: string | null;
  packVersion: string | null;
  unitKey: string | null;
  connectionId: string | null;
  externalId: string | null;
  externalUri: string | null;
}

const TRIGGER_SELECT = {
  id: true,
  status: true,
  publicId: true,
  packKey: true,
  packVersion: true,
  unitKey: true,
  connectionId: true,
  externalId: true,
  externalUri: true,
} as const;

/** SSRF-hardened SafeFetch (reuses the engine's egress contract). */
function hardenedFetch(): SafeFetch {
  return buildRunContext({
    runId: 'webhook-lifecycle',
    stepId: 'webhook-lifecycle',
    nodeId: 'webhook-lifecycle',
    attempt: 1,
    mode: 'live',
    inputs: {},
    abortSignal: new AbortController().signal,
  }).fetch;
}

function webhookDef(
  app: FastifyInstance,
  packKey: string | null,
  packVersion: string | null,
  unitKey: string | null,
): WebhookTriggerDefinition | null {
  if (!packKey || !packVersion || !unitKey) return null;
  const def = app.units.getTrigger(packKey, packVersion, unitKey);
  return def?.type === 'webhook' ? def : null;
}

async function loadConnAndMeta(
  app: FastifyInstance,
  connectionId: string,
): Promise<{ cred: unknown; meta: Record<string, unknown> } | null> {
  return withTenantTx(async (tx) => {
    const cred = await loadConnectionCredential(tx, app.oauth.kek, connectionId);
    if (!cred) return null;
    const row = await tx.connection.findUnique({
      where: { id: connectionId },
      select: { metadata: true },
    });
    return { cred, meta: (row?.metadata ?? {}) as Record<string, unknown> };
  });
}

/** Best-effort provider unsubscribe + remove the trigger row. */
async function teardownRow(app: FastifyInstance, row: TriggerRow): Promise<void> {
  const def = webhookDef(app, row.packKey, row.packVersion, row.unitKey);
  let unregistered = true;
  if (def?.unregister && row.externalId && row.connectionId) {
    const loaded = await loadConnAndMeta(app, row.connectionId);
    if (loaded) {
      try {
        await def.unregister({
          connection: loaded.cred,
          connectionMeta: loaded.meta,
          callbackUrl: '',
          publicId: row.publicId ?? '',
          fetch: hardenedFetch(),
          nodeInputs: {},
          externalId: row.externalId,
          externalUri: row.externalUri,
        });
      } catch (err) {
        unregistered = false;
        app.log.warn(
          { err, triggerId: row.id, externalId: row.externalId },
          '[webhook] provider unregister failed',
        );
      }
    }
  }
  await withTenantTx((tx) =>
    unregistered
      ? // Cleanly removed at the provider → drop the row.
        tx.trigger.delete({ where: { id: row.id } })
      : // Provider still has it → pause so inbound deliveries are rejected (no
        // processing of dead traffic) and a later teardown can retry the delete.
        tx.trigger.update({ where: { id: row.id }, data: { status: 'paused' } }),
  );
}

/**
 * Ensure the provider subscription matches the deployed graph for (flow, env).
 * Idempotent: re-deploying the same trigger is a no-op.
 */
export async function reconcileWebhookTriggers(args: ReconcileArgs): Promise<ReconcileResult> {
  const { app, orgId, projectId, flowId, env, graph } = args;
  enterTenant({ orgId });

  const startNode: FlowNode | undefined = graph.nodes.find((n) => n.id === graph.startNodeId);
  const def = startNode
    ? webhookDef(app, startNode.packKey, startNode.packVersion, startNode.unitKey)
    : null;

  const existing = await withTenantTx((tx) =>
    tx.trigger.findFirst({ where: { flowId, env, type: 'webhook' }, select: TRIGGER_SELECT }),
  );

  // No webhook trigger in this graph anymore → tear down any leftover.
  if (!def || !startNode) {
    if (existing) await teardownRow(app, existing);
    return { status: 'no-webhook' };
  }

  // Already registered for the same unit → idempotent no-op.
  if (
    existing?.status === 'active' &&
    existing.externalId &&
    existing.packKey === startNode.packKey &&
    existing.unitKey === startNode.unitKey
  ) {
    return { status: 'ok' };
  }

  // Stale (unit changed) or never registered → clear it out first.
  if (existing) await teardownRow(app, existing);

  const publicId = randomBytes(32).toString('hex');
  const callbackUrl = `${app.oauth.callbackBaseUrl}/hooks/${publicId}`;
  const baseData = {
    orgId,
    projectId,
    flowId,
    env,
    type: 'webhook',
    publicId,
    packKey: startNode.packKey,
    packVersion: startNode.packVersion,
    unitKey: startNode.unitKey,
    connectionId: startNode.connectionId ?? null,
  };

  // Provider doesn't auto-register (user pastes the URL) → just expose the URL.
  if (!def.register) {
    await withTenantTx((tx) => tx.trigger.create({ data: { ...baseData, status: 'active' } }));
    return { status: 'ok', callbackUrl };
  }

  // Auto-register requires a connection (the token that owns the subscription).
  if (!startNode.connectionId) {
    await withTenantTx((tx) => tx.trigger.create({ data: { ...baseData, status: 'error' } }));
    return { status: 'error', message: 'Webhook trigger needs a connection before it can register.' };
  }
  const loaded = await loadConnAndMeta(app, startNode.connectionId);
  if (!loaded) {
    await withTenantTx((tx) => tx.trigger.create({ data: { ...baseData, status: 'error' } }));
    return { status: 'error', message: 'Could not load the connection credential.' };
  }

  try {
    const reg = await def.register({
      connection: loaded.cred,
      connectionMeta: loaded.meta,
      callbackUrl,
      publicId,
      fetch: hardenedFetch(),
      nodeInputs: (startNode.inputs ?? {}) as Record<string, unknown>,
    });
    const signingKeyBytes = reg.signingKey
      ? new Uint8Array(encryptJson(reg.signingKey, app.oauth.kek).bytes)
      : null;
    await withTenantTx((tx) =>
      tx.trigger.create({
        data: {
          ...baseData,
          status: 'active',
          externalId: reg.externalId,
          externalUri: reg.externalUri ?? null,
          hmacSecret: signingKeyBytes,
        },
      }),
    );
    return { status: 'ok', callbackUrl };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'register failed';
    app.log.error({ err, flowId, env }, '[webhook] provider register failed');
    await withTenantTx((tx) => tx.trigger.create({ data: { ...baseData, status: 'error' } }));
    return { status: 'error', message };
  }
}

/** Tear down every webhook subscription for (flow, env) — on undeploy / flow off. */
export async function teardownWebhookTriggers(args: {
  app: FastifyInstance;
  orgId: string;
  flowId: string;
  env: 'test' | 'live';
}): Promise<void> {
  const { app, orgId, flowId, env } = args;
  enterTenant({ orgId });
  const rows = await withTenantTx((tx) =>
    tx.trigger.findMany({ where: { flowId, env, type: 'webhook' }, select: TRIGGER_SELECT }),
  );
  for (const row of rows) {
    await teardownRow(app, row);
  }
}

/** Ingress-side authenticity check — delegates to the pack's `verify()`. */
export async function verifyInboundWebhook(
  app: FastifyInstance,
  row: {
    packKey: string | null;
    packVersion: string | null;
    unitKey: string | null;
    hmacSecret: Buffer | null;
  },
  rawBody: Buffer,
  headers: Record<string, string | undefined>,
): Promise<boolean> {
  const def = webhookDef(app, row.packKey, row.packVersion, row.unitKey);
  // No pack verifier declared → the unguessable URL is the credential.
  if (!def?.verify) return true;
  let signingKey: string | null = null;
  if (row.hmacSecret) {
    try {
      signingKey = decryptJson<string>(row.hmacSecret, app.oauth.kek);
    } catch {
      signingKey = null;
    }
  }
  return def.verify({ rawBody, headers, signingKey });
}
