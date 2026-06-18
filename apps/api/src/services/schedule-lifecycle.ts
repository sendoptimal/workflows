/**
 * Schedule (cron) trigger lifecycle.
 *
 * The schedule trigger definition is purely declarative — the cron expression +
 * IANA timezone are configured per flow in the builder and carried on the start
 * node's `inputs` ({ cronExpression, timezone }). This service is the
 * provider-agnostic glue that, unlike webhooks, makes NO external HTTP calls:
 *   - on deploy/publish → `reconcileScheduleTriggers`: ensure exactly one
 *     schedule `Trigger` row per (flow, env) matching the graph, then register
 *     the cron with the worker's BullMQ scheduler so it fires immediately.
 *   - on undeploy/delete → `teardownScheduleTriggers`: remove the scheduler and
 *     drop the row so it stops firing.
 *
 * `validateCron` is exported so the publish route can reject a bad/missing
 * schedule BEFORE committing a version.
 */
import type { FastifyInstance } from 'fastify';
import { enterTenant, withTenantTx } from '@ncb/db';
import type { FlowGraph, FlowNode } from '@ncb/engine';
import type { TriggerDefinition } from '@ncb/sdk';

export interface ReconcileScheduleArgs {
  app: FastifyInstance;
  orgId: string;
  projectId: string;
  flowId: string;
  env: 'test' | 'live';
  graph: FlowGraph;
}

export interface ReconcileScheduleResult {
  status: 'ok' | 'no-schedule' | 'error';
  message?: string;
  cronExpression?: string;
  timezone?: string;
}

const TRIGGER_SELECT = {
  id: true,
  cronExpression: true,
  timezone: true,
} as const;

function scheduleDef(
  app: FastifyInstance,
  packKey: string | null,
  packVersion: string | null,
  unitKey: string | null,
): TriggerDefinition | null {
  if (!packKey || !packVersion || !unitKey) return null;
  const def = app.units.getTrigger(packKey, packVersion, unitKey);
  return def?.type === 'schedule' ? def : null;
}

/** Pull the configured cron + timezone off a schedule trigger's start node. */
export function readScheduleConfig(node: FlowNode | undefined): {
  cronExpression: string;
  timezone: string;
} {
  const inputs = (node?.inputs ?? {}) as Record<string, unknown>;
  const cronExpression =
    typeof inputs.cronExpression === 'string' ? inputs.cronExpression.trim() : '';
  const timezone =
    typeof inputs.timezone === 'string' && inputs.timezone.trim() ? inputs.timezone.trim() : 'UTC';
  return { cronExpression, timezone };
}

/**
 * Ensure the schedule `Trigger` row + BullMQ scheduler match the deployed graph
 * for (flow, env). Idempotent: re-deploying the same schedule updates in place.
 * Always safe to call — when the start node is NOT a schedule trigger it tears
 * down any leftover schedule rows.
 */
export async function reconcileScheduleTriggers(
  args: ReconcileScheduleArgs,
): Promise<ReconcileScheduleResult> {
  const { app, orgId, projectId, flowId, env, graph } = args;
  enterTenant({ orgId });

  const startNode: FlowNode | undefined = graph.nodes.find((n) => n.id === graph.startNodeId);
  const def = startNode
    ? scheduleDef(app, startNode.packKey, startNode.packVersion, startNode.unitKey)
    : null;

  const existing = await withTenantTx((tx) =>
    tx.trigger.findFirst({ where: { flowId, env, type: 'schedule' }, select: TRIGGER_SELECT }),
  );

  // No schedule trigger in this graph anymore → tear down any leftover.
  if (!def || !startNode) {
    if (existing) {
      await app.engine.removeSchedule(existing.id).catch((err: unknown) => {
        app.log.warn({ err, triggerId: existing.id }, '[schedule] removeSchedule failed');
      });
      await withTenantTx((tx) => tx.trigger.delete({ where: { id: existing.id } }));
    }
    return { status: 'no-schedule' };
  }

  const { cronExpression, timezone } = readScheduleConfig(startNode);
  if (!cronExpression) {
    return { status: 'error', message: 'Pick a schedule for this trigger before publishing.' };
  }
  const cronErr = validateCron(cronExpression);
  if (cronErr) return { status: 'error', message: cronErr };
  const tzErr = validateTimezone(timezone);
  if (tzErr) return { status: 'error', message: tzErr };

  const triggerId = existing
    ? await withTenantTx(async (tx) => {
        await tx.trigger.update({
          where: { id: existing.id },
          data: {
            status: 'active',
            cronExpression,
            timezone,
            packKey: startNode.packKey,
            packVersion: startNode.packVersion,
            unitKey: startNode.unitKey,
          },
        });
        return existing.id;
      })
    : await withTenantTx(async (tx) => {
        const row = await tx.trigger.create({
          data: {
            orgId,
            projectId,
            flowId,
            env,
            type: 'schedule',
            status: 'active',
            cronExpression,
            timezone,
            packKey: startNode.packKey,
            packVersion: startNode.packVersion,
            unitKey: startNode.unitKey,
          },
          select: { id: true },
        });
        return row.id;
      });

  // Register with the worker's scheduler so it starts firing now (best-effort —
  // the worker also reconciles every schedule on boot).
  await app.engine.upsertSchedule(triggerId, cronExpression, timezone).catch((err: unknown) => {
    app.log.warn({ err, triggerId }, '[schedule] upsertSchedule failed');
  });

  return { status: 'ok', cronExpression, timezone };
}

/** Tear down every schedule for (flow, env) — on undeploy / flow delete. */
export async function teardownScheduleTriggers(args: {
  app: FastifyInstance;
  orgId: string;
  flowId: string;
  env: 'test' | 'live';
}): Promise<void> {
  const { app, orgId, flowId, env } = args;
  enterTenant({ orgId });
  const rows = await withTenantTx((tx) =>
    tx.trigger.findMany({ where: { flowId, env, type: 'schedule' }, select: { id: true } }),
  );
  for (const row of rows) {
    await app.engine.removeSchedule(row.id).catch((err: unknown) => {
      app.log.warn({ err, triggerId: row.id }, '[schedule] removeSchedule failed');
    });
  }
  await withTenantTx((tx) => tx.trigger.deleteMany({ where: { flowId, env, type: 'schedule' } }));
}

// ─── Cron validation ─────────────────────────────────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

interface FieldSpec {
  name: string;
  min: number;
  max: number;
  names?: string[];
}

// Standard 5-field cron: minute hour day-of-month month day-of-week.
const FIELDS: FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS },
  { name: 'day-of-week', min: 0, max: 7, names: DOW },
];

/**
 * Validate a standard 5-field cron expression (the shape BullMQ accepts).
 * Returns an error message, or `null` when valid. Supports `*`, lists (`a,b`),
 * ranges (`a-b`), steps (`* /n`, `a-b/n`, `a/n`), and month/day-of-week names.
 */
export function validateCron(expr: string): string | null {
  const trimmed = expr.trim();
  if (!trimmed) return 'Schedule is empty.';
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return `A cron expression must have 5 fields (got ${String(parts.length)}): minute hour day-of-month month day-of-week.`;
  }
  for (let i = 0; i < FIELDS.length; i++) {
    const err = validateField(parts[i]!, FIELDS[i]!);
    if (err) return `Invalid ${FIELDS[i]!.name}: ${err}`;
  }
  return null;
}

function validateField(field: string, spec: FieldSpec): string | null {
  for (const part of field.split(',')) {
    if (part === '') return `empty value in "${field}".`;
    const [rangePart, stepPart, ...extra] = part.split('/');
    if (extra.length > 0) return `too many "/" in "${part}".`;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) === 0) {
        return `step must be a positive number in "${part}".`;
      }
    }
    if (rangePart === '*' || rangePart === undefined) continue;
    const bounds = rangePart.split('-');
    if (bounds.length > 2) return `bad range "${rangePart}".`;
    for (const b of bounds) {
      const n = parseValue(b, spec);
      if (n === null)
        return `"${b}" is not a valid value (expected ${String(spec.min)}–${String(spec.max)}).`;
      if (n < spec.min || n > spec.max) {
        return `"${b}" is out of range ${String(spec.min)}–${String(spec.max)}.`;
      }
    }
  }
  return null;
}

function parseValue(token: string, spec: FieldSpec): number | null {
  if (/^\d+$/.test(token)) return Number(token);
  if (spec.names) {
    const idx = spec.names.indexOf(token.toLowerCase());
    if (idx >= 0) return idx + spec.min;
  }
  return null;
}

/**
 * Validate an IANA timezone the same way BullMQ's cron-parser will interpret it.
 * An unknown zone would make `upsertJobScheduler` throw at schedule time, so we
 * reject it up front. Empty is allowed (the caller defaults it to UTC).
 */
export function validateTimezone(tz: string): string | null {
  if (!tz) return null;
  try {
    // Throws RangeError for an unknown zone.
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return null;
  } catch {
    return `Unknown timezone "${tz}".`;
  }
}
