/**
 * TenantPrismaService — every tenant-scoped DB access goes through here.
 *
 * Contract:
 *   1. Caller establishes a tenant context (orgId required, projectId optional)
 *      via `runWithTenant({ orgId, projectId }, async () => { ... })`.
 *   2. Inside that callback, `withTenantTx(work)` opens a Prisma transaction,
 *      calls Postgres `set_tenant(p_org, p_project)` so RLS policies see the
 *      session variables, then runs `work(tx)`.
 *   3. Repository code MUST receive `tx` and never reach for the raw client.
 *      An ESLint rule + the `no-raw-prisma` contract test enforce this.
 *
 * The tenant context flows through `async`/`await` via Node's
 * `AsyncLocalStorage`. A request that drops out of a stored context will
 * throw `MissingTenantContextError`, which is the desired fail-closed
 * behaviour for the RLS defense-in-depth model.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { NcbError } from '@ncb/shared';

import { getPrismaClient } from './client.js';
import type { Prisma } from './generated/client/client.js';

export interface TenantContext {
  readonly orgId: string;
  readonly projectId?: string;
  readonly userId?: string;
}

// PrismaClient's $transaction callback receives an "interactive" client whose
// type is exported by the generated namespace as `Prisma.TransactionClient`.
export type Tx = Prisma.TransactionClient;

const storage = new AsyncLocalStorage<TenantContext>();

export class MissingTenantContextError extends NcbError {
  constructor() {
    super('MISSING_TENANT_CONTEXT', 'Database access attempted outside a tenant context');
  }
}

export function runWithTenant<T>(ctx: TenantContext, work: () => Promise<T>): Promise<T> {
  return storage.run(ctx, work);
}

/**
 * Imperatively set the tenant context for the current async scope and all
 * descendants. Intended for framework integrations (e.g. a Fastify preHandler)
 * where wrapping the entire downstream handler in a callback is awkward.
 */
export function enterTenant(ctx: TenantContext): void {
  storage.enterWith(ctx);
}

export function currentTenant(): TenantContext {
  const ctx = storage.getStore();
  if (ctx === undefined) {
    throw new MissingTenantContextError();
  }
  return ctx;
}

export function tryCurrentTenant(): TenantContext | undefined {
  return storage.getStore();
}

/**
 * Open a transaction inside the current tenant context.
 *
 * Note: RLS session variables (`set_tenant(...)`) are NOT applied yet — that
 * landed with the dropped partitioning/RLS migration and will be reintroduced
 * in a later phase. For now this just enforces the fail-closed contract: code
 * cannot reach a transaction without an established tenant context.
 */
export async function withTenantTx<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  currentTenant(); // throws MissingTenantContextError if none
  const prisma = getPrismaClient();
  return prisma.$transaction((tx) => work(tx));
}
