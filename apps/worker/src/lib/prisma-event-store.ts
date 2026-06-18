/**
 * Postgres-backed EventStore.
 *
 * Folds engine events into the Run / RunStep / RunLog projection tables so
 * run state is visible without querying Redis or BullMQ.
 *
 * Event → DB mapping:
 *   run.started      → INSERT Run (status='running')
 *   step.started     → INSERT RunStep (status='running')
 *   step.completed   → UPDATE RunStep (status='succeeded', output, durationMs)
 *   step.retried     → UPDATE RunStep (attempt, status='running')
 *   step.failed      → UPDATE RunStep (status='failed', errorCode, errorMessage) + INSERT RunLog
 *   run.completed    → UPDATE Run (status='succeeded', finishedAt, durationMs)
 *   run.failed       → UPDATE Run (status='failed', finishedAt) + INSERT RunLog
 *   run.filtered     → UPDATE Run (status='filtered', finishedAt) + INSERT RunLog (info)
 */
import { randomUUID } from 'node:crypto';
import { getPrismaClient, enterTenant } from '@ncb/db';
import type { EventStore, AppendableEvent, RunEvent } from '@ncb/engine';

export interface RunMeta {
  projectId: string;
  flowId: string;
  flowVersionId: string;
  triggerId?: string | null;
  env: string;
  inputPayload?: unknown;
}

/**
 * Create a Prisma-backed EventStore scoped to one run.
 * `meta` contains the fields needed to create the Run row on `run.started`.
 */
export function createPrismaEventStore(orgId: string, meta: RunMeta): EventStore {
  let seq = 0;
  let runStartedAt: Date | null = null;

  return {
    async append(input: AppendableEvent): Promise<RunEvent> {
      seq += 1;
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const ev: RunEvent = { ...input, id, createdAt, seq };

      // Enter tenant RLS context
      enterTenant({ orgId });
      const db = getPrismaClient();

      try {
        switch (input.type) {
          case 'run.started': {
            runStartedAt = new Date();
            await db.run.create({
              data: {
                id: input.runId,
                orgId,
                projectId: meta.projectId,
                flowId: meta.flowId,
                flowVersionId: meta.flowVersionId,
                triggerId: meta.triggerId ?? null,
                env: meta.env,
                status: 'running',
                startedAt: runStartedAt,
                concurrencyKey: `org:${orgId}`,
                inputPayload: (meta.inputPayload ?? null) as never,
              },
            });
            break;
          }

          case 'step.started': {
            const p = input.payload as {
              packKey?: string;
              packVersion?: string;
              unitKey?: string;
              unitVersion?: number;
              input?: unknown;
              attempt?: number;
            };
            await db.runStep.upsert({
              where: {
                runId_nodeId_attempt: {
                  runId: input.runId,
                  nodeId: input.nodeId ?? '',
                  attempt: input.attempt ?? 1,
                },
              },
              create: {
                id: randomUUID(),
                orgId,
                runId: input.runId,
                nodeId: input.nodeId ?? '',
                packKey: p.packKey ?? '',
                packVersion: p.packVersion ?? '',
                unitKey: p.unitKey ?? '',
                unitVersion: p.unitVersion ?? 1,
                status: 'running',
                attempt: input.attempt ?? 1,
                startedAt: new Date(),
                input: (p.input ?? null) as never,
              },
              update: {
                status: 'running',
                startedAt: new Date(),
                input: (p.input ?? null) as never,
              },
            });
            break;
          }

          case 'step.completed': {
            const p = input.payload as { output?: unknown; durationMs?: number };
            await db.runStep.updateMany({
              where: {
                runId: input.runId,
                nodeId: input.nodeId ?? '',
                attempt: input.attempt ?? 1,
              },
              data: {
                status: 'succeeded',
                finishedAt: new Date(),
                durationMs: p.durationMs ?? null,
                output: (p.output ?? null) as never,
              },
            });
            break;
          }

          case 'step.retried': {
            await db.runStep.updateMany({
              where: {
                runId: input.runId,
                nodeId: input.nodeId ?? '',
                attempt: (input.attempt ?? 2) - 1,
              },
              data: { status: 'failed', finishedAt: new Date() },
            });
            break;
          }

          case 'step.failed': {
            const p = input.payload as {
              errorCode?: string;
              errorMessage?: string;
              durationMs?: number;
            };
            await db.runStep.updateMany({
              where: {
                runId: input.runId,
                nodeId: input.nodeId ?? '',
                attempt: input.attempt ?? 1,
              },
              data: {
                status: 'failed',
                finishedAt: new Date(),
                durationMs: p.durationMs ?? null,
                errorCode: p.errorCode ?? null,
                errorMessage: p.errorMessage ?? null,
              },
            });
            await db.runLog.create({
              data: {
                id: randomUUID(),
                orgId,
                runId: input.runId,
                nodeId: input.nodeId ?? null,
                level: 'error',
                message: p.errorMessage ?? p.errorCode ?? 'Step failed',
              },
            });
            break;
          }

          case 'run.completed': {
            const now = new Date();
            const durationMs = runStartedAt ? now.getTime() - runStartedAt.getTime() : null;
            await db.run.update({
              where: { id: input.runId },
              data: { status: 'succeeded', finishedAt: now, durationMs },
            });
            break;
          }

          case 'run.failed': {
            const p = input.payload as {
              errorCode?: string;
              errorMessage?: string;
              nodeId?: string;
            };
            const now = new Date();
            const durationMs = runStartedAt ? now.getTime() - runStartedAt.getTime() : null;
            await db.run.update({
              where: { id: input.runId },
              data: { status: 'failed', finishedAt: now, durationMs },
            });
            const msg = p.errorMessage ?? p.errorCode ?? 'Run failed';
            await db.runLog.create({
              data: {
                id: randomUUID(),
                orgId,
                runId: input.runId,
                nodeId: p.nodeId ?? null,
                level: 'error',
                message: msg,
              },
            });
            break;
          }

          case 'run.filtered': {
            const p = input.payload as { nodeId?: string; reason?: string };
            const now = new Date();
            const durationMs = runStartedAt ? now.getTime() - runStartedAt.getTime() : null;
            await db.run.update({
              where: { id: input.runId },
              data: { status: 'filtered', finishedAt: now, durationMs },
            });
            await db.runLog.create({
              data: {
                id: randomUUID(),
                orgId,
                runId: input.runId,
                nodeId: p.nodeId ?? null,
                level: 'info',
                message: p.reason ?? 'Run stopped by filter',
              },
            });
            break;
          }

          default:
            break;
        }
      } catch (err) {
        // Don't crash the run because of a logging failure — just warn
        console.warn(`[PrismaEventStore] failed to persist event ${input.type}:`, err);
      }

      return ev;
    },

    // list() is only needed for tests / replay — not called during live execution
    list(runId: string): Promise<RunEvent[]> {
      void runId;
      return Promise.resolve([]);
    },
  };
}
