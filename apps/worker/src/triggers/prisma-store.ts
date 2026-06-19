/**
 * `TriggerStore` implementation backed by Prisma. Runs without a tenant
 * context — the scheduler is a system process that needs to see all orgs.
 */
import { getPrismaClient } from '@ncb/db';
import type { DeploymentRecord, TriggerRecord, TriggerStore } from './index.js';

export function prismaTriggerStore(): TriggerStore {
  const prisma = getPrismaClient();
  return {
    async listTimeBasedTriggers() {
      const rows = await prisma.trigger.findMany({
        where: { type: { in: ['schedule', 'polling'] }, status: 'active' },
        select: TRIGGER_SELECT,
      });
      return rows.map(rowToRecord);
    },
    async loadTrigger(triggerId) {
      const row = await prisma.trigger.findUnique({
        where: { id: triggerId },
        select: TRIGGER_SELECT,
      });
      return row ? rowToRecord(row) : null;
    },
    async resolveDeployment(flowId, env) {
      const dep = await prisma.flowDeployment.findUnique({
        where: { flowId_env: { flowId, env } },
        select: { flowVersionId: true },
      });
      if (!dep) return null;
      const version = await prisma.flowVersion.findUnique({
        where: { id: dep.flowVersionId },
        select: { graph: true },
      });
      if (!version) return null;
      return { flowVersionId: dep.flowVersionId, graph: version.graph } satisfies DeploymentRecord;
    },
  };
}

// Single source of truth for the columns both reads need. packKey/unitKey/
// connectionId are REQUIRED on the polling hot path: processTriggerJob dispatches
// the poll with packKey/unitKey, and processPollJob short-circuits to
// `no_connection` without connectionId — omitting them silently kills every
// polling trigger.
const TRIGGER_SELECT = {
  id: true,
  orgId: true,
  projectId: true,
  flowId: true,
  env: true,
  status: true,
  type: true,
  cronExpression: true,
  timezone: true,
  pollIntervalSec: true,
  packKey: true,
  unitKey: true,
  connectionId: true,
} as const;

interface RawTriggerRow {
  id: string;
  orgId: string;
  projectId: string;
  flowId: string;
  env: string;
  status: string;
  type: string;
  cronExpression: string | null;
  timezone: string | null;
  pollIntervalSec: number | null;
  packKey: string | null;
  unitKey: string | null;
  connectionId: string | null;
}

function rowToRecord(r: RawTriggerRow): TriggerRecord {
  return {
    id: r.id,
    orgId: r.orgId,
    projectId: r.projectId,
    flowId: r.flowId,
    env: r.env === 'live' ? 'live' : 'test',
    status: r.status === 'paused' || r.status === 'error' ? r.status : 'active',
    type:
      r.type === 'schedule' || r.type === 'polling' || r.type === 'webhook' || r.type === 'manual'
        ? r.type
        : 'manual',
    cronExpression: r.cronExpression,
    timezone: r.timezone,
    pollIntervalSec: r.pollIntervalSec,
    packKey: r.packKey,
    unitKey: r.unitKey,
    connectionId: r.connectionId,
  };
}
