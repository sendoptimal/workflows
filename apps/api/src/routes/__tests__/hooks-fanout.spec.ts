/**
 * Integration test for connection-scoped webhook FAN-OUT at the real HTTP edge.
 *
 * Spins up a minimal Fastify app with the actual `hooksRoutes`, the real unit
 * registry (so Stripe's verify/filter/dedupe run for real), a mocked engine
 * producer, and the live test database. It seeds a shared ConnectionWebhook plus
 * two flows on the same Stripe connection (one on charge.succeeded, one on
 * invoice.paid) and POSTs signed deliveries to `/hooks/:publicId`.
 *
 * This guards the worst-failure modes of fan-out: routing the WRONG flow,
 * double-firing (dedupe), accepting a bad signature, and firing on an
 * unsubscribed event.
 *
 * Requires Postgres (docker compose up postgres). Skips cleanly if unreachable.
 */
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import sensible from '@fastify/sensible';
import { validatorCompiler, serializerCompiler } from 'fastify-type-provider-zod';
import { generateKek, staticKekProvider, encryptJson, type KekProvider } from '@ncb/crypto';
import { getPrismaClient, enterTenant } from '@ncb/db';
import { bootRegistry } from '../../registry/index.js';
import { hooksRoutes } from '../hooks.js';

// Load DATABASE_URL from the repo-root .env without pulling in a dotenv dep.
const here = dirname(fileURLToPath(import.meta.url));
if (!process.env.DATABASE_URL) {
  try {
    const envText = readFileSync(resolve(here, '../../../../../.env'), 'utf8');
    const m = /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(envText);
    if (m) process.env.DATABASE_URL = m[1];
  } catch {
    // no .env → DB probe below will skip the suite
  }
}

// Probe the DB once so the suite skips cleanly when Postgres isn't running.
let dbUp = false;
try {
  await getPrismaClient().$queryRaw`SELECT 1`;
  dbUp = true;
} catch {
  // leave dbUp false → describe.skipIf below skips the suite
}

interface Decoratable {
  decorate(name: string, value: unknown): unknown;
}
interface EnqueueInput {
  flowId: string;
  triggerId?: string | null;
  idempotencyKey?: string;
}

describe.skipIf(!dbUp)('webhook fan-out ingress (connection-scoped)', () => {
  const ORG = '00000000-0000-0000-0000-0000000000fa';
  const PROJECT = randomUUID();
  const CONNECTION = randomUUID();
  const FLOW_CHARGE = randomUUID();
  const FLOW_INVOICE = randomUUID();
  const secret = `whsec_${randomBytes(8).toString('hex')}`;
  const publicId = randomBytes(32).toString('hex');
  const kek: KekProvider = staticKekProvider(generateKek(), 1);
  // Resolved in beforeAll, not here: the describe body runs at collection time
  // even when the suite is skipped, and getPrismaClient() throws when
  // DATABASE_URL is unset (e.g. CI without a DB). Deferring keeps skipIf clean.
  let db: ReturnType<typeof getPrismaClient>;

  let app: FastifyInstance;
  let enqueued: EnqueueInput[] = [];

  const graphFor = (unitKey: string, packVersion: string) => ({
    startNodeId: 'n1',
    nodes: [{ id: 'n1', packKey: 'stripe', packVersion, unitKey, inputs: {} }],
  });

  function sign(raw: string): Record<string, string> {
    const t = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
    return { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${sig}` };
  }

  function post(body: unknown, headers?: Record<string, string>) {
    const raw = JSON.stringify(body);
    return app.inject({
      method: 'POST',
      url: `/hooks/${publicId}`,
      headers: headers ?? sign(raw),
      payload: raw,
    });
  }

  async function clean(): Promise<void> {
    await db.connectionWebhook.deleteMany({ where: { orgId: ORG } });
    await db.trigger.deleteMany({ where: { orgId: ORG } });
    await db.flowDeployment.deleteMany({ where: { orgId: ORG } });
    await db.flowVersion.deleteMany({ where: { orgId: ORG } });
  }

  beforeAll(async () => {
    db = getPrismaClient();
    const { registry } = await bootRegistry();
    const packVersion = registry.listPacks().find((p) => p.key === 'stripe')?.version;
    if (!packVersion) throw new Error('stripe pack not registered');

    enterTenant({ orgId: ORG });
    await clean();

    await db.connectionWebhook.create({
      data: {
        orgId: ORG,
        projectId: PROJECT,
        connectionId: CONNECTION,
        env: 'live',
        packKey: 'stripe',
        packVersion,
        publicId,
        hmacSecret: Buffer.from(encryptJson(secret, kek).bytes),
        externalId: 'we_test',
        enabledEvents: ['charge.succeeded', 'invoice.paid'],
      },
    });

    for (const [flowId, unitKey, fvId] of [
      [FLOW_CHARGE, 'charge_succeeded', randomUUID()] as const,
      [FLOW_INVOICE, 'invoice_paid', randomUUID()] as const,
    ]) {
      await db.trigger.create({
        data: {
          orgId: ORG,
          projectId: PROJECT,
          flowId,
          env: 'live',
          type: 'webhook',
          status: 'active',
          packKey: 'stripe',
          packVersion,
          unitKey,
          connectionId: CONNECTION,
        },
      });
      await db.flowVersion.create({
        data: {
          id: fvId,
          orgId: ORG,
          projectId: PROJECT,
          flowId,
          version: 1,
          status: 'published',
          graph: graphFor(unitKey, packVersion),
        },
      });
      await db.flowDeployment.create({
        data: { orgId: ORG, projectId: PROJECT, flowId, flowVersionId: fvId, env: 'live' },
      });
    }

    app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(sensible);
    (app as unknown as Decoratable).decorate('units', registry);
    (app as unknown as Decoratable).decorate('engine', {
      enabled: true,
      enqueueRun: (input: EnqueueInput) => {
        enqueued.push(input);
        return Promise.resolve({ runId: randomUUID(), jobId: null, enqueued: true });
      },
      upsertSchedule: () => Promise.resolve(),
      removeSchedule: () => Promise.resolve(),
      close: () => Promise.resolve(),
    });
    (app as unknown as Decoratable).decorate('oauth', {
      kek,
      callbackBaseUrl: 'http://test.local',
    });
    await app.register(hooksRoutes);
    await app.ready();
  }, 30_000);

  afterAll(async () => {
    if (app) await app.close();
    await clean();
    await db.$disconnect();
  });

  beforeEach(() => {
    enqueued = [];
  });

  it('routes a charge.succeeded delivery to ONLY the charge flow', async () => {
    const res = await post({
      id: `evt_${randomUUID()}`,
      type: 'charge.succeeded',
      data: { object: { id: 'ch_1' } },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json<{ fanout: number }>().fanout).toBe(1);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.flowId).toBe(FLOW_CHARGE);
  });

  it('routes an invoice.paid delivery to ONLY the invoice flow', async () => {
    const res = await post({
      id: `evt_${randomUUID()}`,
      type: 'invoice.paid',
      data: { object: { id: 'in_1' } },
    });
    expect(res.statusCode).toBe(202);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.flowId).toBe(FLOW_INVOICE);
  });

  it('does not fire for an event no trigger subscribes to', async () => {
    const res = await post({
      id: `evt_${randomUUID()}`,
      type: 'customer.created',
      data: { object: {} },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json<{ fanout: number }>().fanout).toBe(0);
    expect(enqueued).toHaveLength(0);
  });

  it('rejects a bad signature and enqueues nothing', async () => {
    const raw = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type: 'charge.succeeded',
      data: { object: {} },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/hooks/${publicId}`,
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=123,v1=deadbeef' },
      payload: raw,
    });
    expect(res.statusCode).toBe(401);
    expect(enqueued).toHaveLength(0);
  });

  it('collapses a redelivery of the same event (per-trigger dedupe)', async () => {
    const evt = {
      id: `evt_${randomUUID()}`,
      type: 'charge.succeeded',
      data: { object: { id: 'ch_2' } },
    };
    const first = await post(evt);
    expect(first.json<{ fanout: number }>().fanout).toBe(1);

    enqueued = [];
    const second = await post(evt); // same event id → duplicate
    expect(second.json<{ fanout: number }>().fanout).toBe(0);
    expect(enqueued).toHaveLength(0);
  });

  it('returns 404 for an unknown publicId', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/hooks/${'0'.repeat(64)}`,
      payload: '{}',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(404);
  });
});
