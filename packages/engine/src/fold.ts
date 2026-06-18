import type {
  RunEvent,
  StepStartedPayload,
  StepCompletedPayload,
  StepFailedPayload,
  RunFailedPayload,
  RunFilteredPayload,
} from './events.js';

/**
 * Pure folder: `run_events` → (run, run_steps[]) projection.
 *
 * The output is the canonical shape we persist into the `Run` and `RunStep`
 * tables. Rebuilding from a fresh event list MUST be byte-identical to the
 * incremental projection we maintained while writing — this is the
 * event-log durability contract.
 */

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'filtered';
export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed';

export interface RunProjection {
  id: string;
  orgId: string;
  status: RunStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  taskCount: number;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface StepProjection {
  runId: string;
  orgId: string;
  nodeId: string;
  attempt: number;
  packKey: string;
  packVersion: string;
  unitKey: string;
  unitVersion: number;
  status: StepStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  input: unknown;
  output: unknown;
  errorCode: string | null;
  errorMessage: string | null;
  taskCount: number;
}

export interface Projection {
  run: RunProjection;
  steps: StepProjection[];
}

function readPayload<T>(ev: RunEvent): T {
  return ev.payload as unknown as T;
}

export function fold(events: readonly RunEvent[]): Projection {
  if (events.length === 0) throw new Error('fold: empty event list');
  const head = events[0]!;
  const run: RunProjection = {
    id: head.runId,
    orgId: head.orgId,
    status: 'queued',
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    taskCount: 0,
    errorCode: null,
    errorMessage: null,
  };

  const stepIndex = new Map<string, StepProjection>();
  const order: string[] = [];
  const keyOf = (nodeId: string, attempt: number): string => `${nodeId}\u0000${String(attempt)}`;

  for (const ev of events) {
    switch (ev.type) {
      case 'run.started': {
        run.status = 'running';
        run.startedAt = ev.createdAt;
        break;
      }
      case 'step.started': {
        if (ev.nodeId === null || ev.attempt === null) break;
        const p = readPayload<StepStartedPayload>(ev);
        const k = keyOf(ev.nodeId, ev.attempt);
        const sp: StepProjection = {
          runId: ev.runId,
          orgId: ev.orgId,
          nodeId: ev.nodeId,
          attempt: ev.attempt,
          packKey: p.packKey,
          packVersion: p.packVersion,
          unitKey: p.unitKey,
          unitVersion: p.unitVersion,
          status: 'running',
          startedAt: ev.createdAt,
          finishedAt: null,
          durationMs: null,
          input: p.input,
          output: null,
          errorCode: null,
          errorMessage: null,
          taskCount: 1,
        };
        stepIndex.set(k, sp);
        order.push(k);
        break;
      }
      case 'step.completed': {
        if (ev.nodeId === null || ev.attempt === null) break;
        const p = readPayload<StepCompletedPayload>(ev);
        const sp = stepIndex.get(keyOf(ev.nodeId, ev.attempt));
        if (!sp) break;
        sp.status = 'succeeded';
        sp.finishedAt = ev.createdAt;
        sp.durationMs = p.durationMs;
        sp.output = p.output;
        run.taskCount += sp.taskCount;
        break;
      }
      case 'step.failed': {
        if (ev.nodeId === null || ev.attempt === null) break;
        const p = readPayload<StepFailedPayload>(ev);
        const sp = stepIndex.get(keyOf(ev.nodeId, ev.attempt));
        if (!sp) break;
        sp.status = 'failed';
        sp.finishedAt = ev.createdAt;
        sp.durationMs = p.durationMs;
        sp.errorCode = p.errorCode;
        sp.errorMessage = p.errorMessage;
        break;
      }
      case 'step.retried': {
        // Metadata-only; the next `step.started` carries the new attempt row.
        break;
      }
      case 'run.completed': {
        run.status = 'succeeded';
        run.finishedAt = ev.createdAt;
        run.durationMs = diffMs(run.startedAt, ev.createdAt);
        break;
      }
      case 'run.failed': {
        const p = readPayload<RunFailedPayload>(ev);
        run.status = 'failed';
        run.finishedAt = ev.createdAt;
        run.errorCode = p.errorCode;
        run.errorMessage = p.errorMessage;
        run.durationMs = diffMs(run.startedAt, ev.createdAt);
        break;
      }
      case 'run.filtered': {
        // Clean stop, not an error: no errorCode/errorMessage set.
        readPayload<RunFilteredPayload>(ev);
        run.status = 'filtered';
        run.finishedAt = ev.createdAt;
        run.durationMs = diffMs(run.startedAt, ev.createdAt);
        break;
      }
    }
  }

  return { run, steps: order.map((k) => stepIndex.get(k)!) };
}

function diffMs(start: string | null, end: string): number | null {
  if (start === null) return null;
  return new Date(end).getTime() - new Date(start).getTime();
}
