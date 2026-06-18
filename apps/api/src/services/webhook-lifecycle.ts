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
  env: string;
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
  env: true,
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

function isConnScoped(def: WebhookTriggerDefinition | null): boolean {
  return def?.webhookScope === 'connection';
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

/**
 * Union of provider event names across all ACTIVE webhook triggers on
 * (connectionId, env). This is the set the shared provider endpoint must be
 * subscribed to. Computed AFTER the caller has mutated the trigger rows.
 */
async function unionEvents(
  app: FastifyInstance,
  connectionId: string,
  env: string,
): Promise<string[]> {
  const rows = await withTenantTx((tx) =>
    tx.trigger.findMany({
      where: { connectionId, env, type: 'webhook', status: 'active' },
      select: { packKey: true, packVersion: true, unitKey: true },
    }),
  );
  const events = new Set<string>();
  for (const r of rows) {
    const d = webhookDef(app, r.packKey, r.packVersion, r.unitKey);
    if (d?.webhookEvent) events.add(d.webhookEvent);
  }
  return [...events].sort();
}

/**
 * Ensure the connection's shared provider endpoint exists and is subscribed to
 * exactly the current union of events. Creates it on first use, updates the
 * event set when it changes, no-ops when already in sync. `def` supplies the
 * pack's `syncWebhookEndpoint` (pack-level behaviour, same across its triggers).
 */
async function syncConnectionWebhook(
  app: FastifyInstance,
  def: WebhookTriggerDefinition,
  args: {
    orgId: string;
    projectId: string;
    connectionId: string;
    env: string;
    packKey: string;
    packVersion: string;
  },
): Promise<void> {
  const { orgId, projectId, connectionId, env, packKey, packVersion } = args;
  if (!def.syncWebhookEndpoint)
    throw new Error('pack declares webhookScope:connection but no syncWebhookEndpoint');

  const events = await unionEvents(app, connectionId, env);
  const cw = await withTenantTx((tx) =>
    tx.connectionWebhook.findUnique({ where: { connectionId_env: { connectionId, env } } }),
  );

  // Nothing to subscribe to and nothing registered → done.
  if (events.length === 0 && !cw) return;

  const loaded = await loadConnAndMeta(app, connectionId);
  if (!loaded) throw new Error('Could not load the connection credential.');

  if (!cw) {
    const publicId = randomBytes(32).toString('hex');
    const callbackUrl = `${app.oauth.callbackBaseUrl}/hooks/${publicId}`;
    const reg = await def.syncWebhookEndpoint({
      connection: loaded.cred,
      connectionMeta: loaded.meta,
      callbackUrl,
      publicId,
      fetch: hardenedFetch(),
      nodeInputs: {},
      events,
    });
    const signingKeyBytes = reg.signingKey
      ? new Uint8Array(encryptJson(reg.signingKey, app.oauth.kek).bytes)
      : null;
    await withTenantTx((tx) =>
      tx.connectionWebhook.create({
        data: {
          orgId,
          projectId,
          connectionId,
          env,
          packKey,
          packVersion,
          publicId,
          externalId: reg.externalId,
          externalUri: reg.externalUri ?? null,
          hmacSecret: signingKeyBytes,
          enabledEvents: events,
        },
      }),
    );
    return;
  }

  // Already registered — only call the provider when the event set changed.
  if (sameSet(cw.enabledEvents, events)) return;
  const callbackUrl = `${app.oauth.callbackBaseUrl}/hooks/${cw.publicId}`;
  const reg = await def.syncWebhookEndpoint({
    connection: loaded.cred,
    connectionMeta: loaded.meta,
    callbackUrl,
    publicId: cw.publicId,
    fetch: hardenedFetch(),
    nodeInputs: {},
    events,
    existing: { externalId: cw.externalId ?? '', externalUri: cw.externalUri },
  });
  const signingKeyBytes = reg.signingKey
    ? new Uint8Array(encryptJson(reg.signingKey, app.oauth.kek).bytes)
    : undefined;
  await withTenantTx((tx) =>
    tx.connectionWebhook.update({
      where: { id: cw.id },
      data: {
        enabledEvents: events,
        externalId: reg.externalId,
        externalUri: reg.externalUri ?? null,
        ...(signingKeyBytes ? { hmacSecret: signingKeyBytes } : {}),
      },
    }),
  );
}

/**
 * After a connection-scoped trigger row is removed, reconcile the shared
 * endpoint: shrink its event set, or delete the provider endpoint entirely when
 * no triggers remain. Call AFTER the trigger row has been deleted.
 */
async function cleanupConnectionWebhook(
  app: FastifyInstance,
  def: WebhookTriggerDefinition | null,
  connectionId: string,
  env: string,
): Promise<void> {
  const cw = await withTenantTx((tx) =>
    tx.connectionWebhook.findUnique({ where: { connectionId_env: { connectionId, env } } }),
  );
  if (!cw) return;

  const events = await unionEvents(app, connectionId, env);

  if (events.length === 0) {
    // Last trigger gone → delete the provider endpoint, then the row. Keep the
    // row if the provider delete fails so a later teardown can retry.
    let removed = true;
    if (def?.unregister && cw.externalId) {
      const loaded = await loadConnAndMeta(app, connectionId);
      if (loaded) {
        try {
          await def.unregister({
            connection: loaded.cred,
            connectionMeta: loaded.meta,
            callbackUrl: '',
            publicId: cw.publicId,
            fetch: hardenedFetch(),
            nodeInputs: {},
            externalId: cw.externalId,
            externalUri: cw.externalUri,
          });
        } catch (err) {
          removed = false;
          app.log.warn(
            { err, connectionId, externalId: cw.externalId },
            '[webhook] connection endpoint delete failed',
          );
        }
      }
    }
    if (removed) await withTenantTx((tx) => tx.connectionWebhook.delete({ where: { id: cw.id } }));
    return;
  }

  // Still has subscribers → shrink the event set if it changed.
  if (sameSet(cw.enabledEvents, events)) return;
  if (!def?.syncWebhookEndpoint) return;
  const loaded = await loadConnAndMeta(app, connectionId);
  if (!loaded) return;
  const callbackUrl = `${app.oauth.callbackBaseUrl}/hooks/${cw.publicId}`;
  const reg = await def.syncWebhookEndpoint({
    connection: loaded.cred,
    connectionMeta: loaded.meta,
    callbackUrl,
    publicId: cw.publicId,
    fetch: hardenedFetch(),
    nodeInputs: {},
    events,
    existing: { externalId: cw.externalId ?? '', externalUri: cw.externalUri },
  });
  const signingKeyBytes = reg.signingKey
    ? new Uint8Array(encryptJson(reg.signingKey, app.oauth.kek).bytes)
    : undefined;
  await withTenantTx((tx) =>
    tx.connectionWebhook.update({
      where: { id: cw.id },
      data: {
        enabledEvents: events,
        externalId: reg.externalId,
        externalUri: reg.externalUri ?? null,
        ...(signingKeyBytes ? { hmacSecret: signingKeyBytes } : {}),
      },
    }),
  );
}

/** Best-effort provider unsubscribe + remove the trigger row. */
async function teardownRow(app: FastifyInstance, row: TriggerRow): Promise<void> {
  const def = webhookDef(app, row.packKey, row.packVersion, row.unitKey);

  // Connection-scoped: the endpoint is shared, so never unregister per-trigger.
  // Drop the row, then reconcile the shared endpoint's event union.
  if (isConnScoped(def) && row.connectionId) {
    await withTenantTx((tx) => tx.trigger.delete({ where: { id: row.id } }));
    await cleanupConnectionWebhook(app, def, row.connectionId, row.env);
    return;
  }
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
 * Reconcile a connection-scoped webhook trigger: upsert this flow's lightweight
 * trigger row (it owns no provider endpoint of its own), then ensure the shared
 * connection endpoint is subscribed to the union of all its triggers' events.
 */
async function reconcileConnectionScope(
  args: ReconcileArgs,
  startNode: FlowNode,
  def: WebhookTriggerDefinition,
): Promise<ReconcileResult> {
  const { app, orgId, projectId, flowId, env } = args;

  const rowData = {
    packKey: startNode.packKey,
    packVersion: startNode.packVersion,
    unitKey: startNode.unitKey,
    connectionId: startNode.connectionId ?? null,
    // The start node's inputs ARE the routing config: the shared-endpoint
    // fan-out (hooks.ts) calls the pack's `filter({ nodeInputs: t.config })` to
    // decide which flows a delivered event belongs to. Without this the fan-out
    // always sees `{}` and matches every flow or none.
    config: (startNode.inputs ?? {}) as never,
    // Connection-scoped triggers carry no endpoint of their own.
    publicId: null,
    externalId: null,
    externalUri: null,
    hmacSecret: null,
  };

  // A connection is required to know which shared endpoint this belongs to.
  if (!startNode.connectionId) {
    await withTenantTx((tx) =>
      tx.trigger.upsert({
        where: { flowId_env_type: { flowId, env, type: 'webhook' } },
        create: { orgId, projectId, flowId, env, type: 'webhook', ...rowData, status: 'error' },
        update: { ...rowData, status: 'error' },
      }),
    );
    return {
      status: 'error',
      message: 'Webhook trigger needs a connection before it can register.',
    };
  }
  const connectionId = startNode.connectionId;

  // Upsert this flow's trigger row, then compute the union AFTER it exists.
  await withTenantTx((tx) =>
    tx.trigger.upsert({
      where: { flowId_env_type: { flowId, env, type: 'webhook' } },
      create: { orgId, projectId, flowId, env, type: 'webhook', ...rowData, status: 'active' },
      update: { ...rowData, status: 'active' },
    }),
  );

  try {
    await syncConnectionWebhook(app, def, {
      orgId,
      projectId,
      connectionId,
      env,
      packKey: startNode.packKey,
      packVersion: startNode.packVersion,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'register failed';
    app.log.error({ err, flowId, env }, '[webhook] connection endpoint sync failed');
    await withTenantTx((tx) =>
      tx.trigger.updateMany({ where: { flowId, env, type: 'webhook' }, data: { status: 'error' } }),
    );
    return { status: 'error', message };
  }

  const cw = await withTenantTx((tx) =>
    tx.connectionWebhook.findUnique({
      where: { connectionId_env: { connectionId, env } },
      select: { publicId: true },
    }),
  );
  return {
    status: 'ok',
    callbackUrl: cw ? `${app.oauth.callbackBaseUrl}/hooks/${cw.publicId}` : undefined,
  };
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

  const connScoped = isConnScoped(def);
  const existingDef = existing
    ? webhookDef(app, existing.packKey, existing.packVersion, existing.unitKey)
    : null;

  // Re-deploying a connection-scoped trigger on the SAME connection keeps the
  // shared endpoint; its event union is reconciled in place below.
  const sameConnEndpoint =
    connScoped &&
    isConnScoped(existingDef) &&
    Boolean(existing?.connectionId) &&
    existing?.connectionId === (startNode.connectionId ?? null);

  // Isolated + same unit + already registered → idempotent no-op.
  if (
    !connScoped &&
    existing?.status === 'active' &&
    existing.externalId &&
    existing.packKey === startNode.packKey &&
    existing.unitKey === startNode.unitKey
  ) {
    return { status: 'ok' };
  }

  // Tear down a stale/changed registration first (different unit/pack/connection,
  // or a switch between isolated and shared) — unless we're keeping the shared
  // endpoint for the same connection.
  if (
    existing &&
    !sameConnEndpoint &&
    (existing.packKey !== startNode.packKey ||
      existing.unitKey !== startNode.unitKey ||
      existing.connectionId !== (startNode.connectionId ?? null))
  ) {
    await teardownRow(app, existing);
  }

  // ── Connection-scoped: one shared endpoint per connection, fan-out by type ──
  if (connScoped) {
    return reconcileConnectionScope(args, startNode, def);
  }

  // Reuse the existing row's publicId so the callback URL stays stable across
  // re-deploys (a paste-in webhook URL must not change every save). Only mint a
  // new one when there's no isolated row to inherit it from (existing is null,
  // or it was a connection-scoped row whose publicId is null).
  const publicId = existing?.publicId ?? randomBytes(32).toString('hex');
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
    // Isolated webhooks route by URL, not by event type, so config is unused for
    // fan-out — but persist the start node's inputs anyway for parity and so a
    // future switch to connection scope already has the routing config.
    config: (startNode.inputs ?? {}) as never,
  };

  // Upsert keyed on the (flowId, env, type) unique: a stale row left `paused` by
  // a failed teardown, or a concurrent publish, can never produce a second row.
  // The `update` overwrites identity-stable fields (orgId/projectId/flowId/env/
  // type are unchanged) plus the fresh publicId/registration data.
  const upsertTrigger = (data: typeof baseData & Record<string, unknown>) =>
    withTenantTx((tx) =>
      tx.trigger.upsert({
        where: { flowId_env_type: { flowId, env, type: 'webhook' } },
        create: data,
        update: data,
      }),
    );

  // Provider doesn't auto-register (user pastes the URL) → just expose the URL.
  if (!def.register) {
    await upsertTrigger({ ...baseData, status: 'active' });
    return { status: 'ok', callbackUrl };
  }

  // Auto-register requires a connection (the token that owns the subscription).
  if (!startNode.connectionId) {
    await upsertTrigger({ ...baseData, status: 'error' });
    return {
      status: 'error',
      message: 'Webhook trigger needs a connection before it can register.',
    };
  }
  const loaded = await loadConnAndMeta(app, startNode.connectionId);
  if (!loaded) {
    await upsertTrigger({ ...baseData, status: 'error' });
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
    await upsertTrigger({
      ...baseData,
      status: 'active',
      externalId: reg.externalId,
      externalUri: reg.externalUri ?? null,
      hmacSecret: signingKeyBytes,
    });
    return { status: 'ok', callbackUrl };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'register failed';
    app.log.error({ err, flowId, env }, '[webhook] provider register failed');
    await upsertTrigger({ ...baseData, status: 'error' });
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
