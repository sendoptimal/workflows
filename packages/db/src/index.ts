/**
 * @ncb/db — Prisma client + TenantPrismaService.
 *
 * Public surface:
 *   - `getPrismaClient()` — bare client. Only `TenantPrismaService` and
 *     migration scripts may call this directly.
 *   - `runWithTenant(ctx, work)` — establishes tenant context for a request.
 *   - `withTenantTx(work)` — opens a Prisma tx with `SET LOCAL app.current_org`
 *     and `app.current_project` so RLS policies see the right session.
 *   - `currentTenant()` / `tryCurrentTenant()` — read the current context.
 *   - `Tx` — type of the transactional client repository code receives.
 *
 * Raw Prisma access outside this module is forbidden (enforced by lint rule
 * + contract test).
 */
export { getPrismaClient, disconnectPrisma, type PrismaClient } from './client.js';
export {
  runWithTenant,
  enterTenant,
  withTenantTx,
  currentTenant,
  tryCurrentTenant,
  MissingTenantContextError,
  type TenantContext,
  type Tx,
} from './tenant.js';

export const DB_PACKAGE_VERSION = '0.0.0';
