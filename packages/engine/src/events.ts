/**
 * Run events — the append-only source of truth. `Run` + `RunStep` rows are
 * pure projections folded from these events; nothing else is allowed to
 * mutate run state.
 */

export const RUN_EVENT_TYPES = [
  'run.started',
  'step.started',
  'step.completed',
  'step.failed',
  'step.retried',
  'run.completed',
  'run.failed',
  'run.filtered',
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

export interface RunEvent {
  id: string;
  runId: string;
  orgId: string;
  /** null for run-level events. */
  nodeId: string | null;
  /** null for run-level events. */
  attempt: number | null;
  type: RunEventType;
  payload: Record<string, unknown>;
  /** ISO 8601 UTC. */
  createdAt: string;
  /** Monotonic append order within (runId). */
  seq: number;
}

export type AppendableEvent = Omit<RunEvent, 'id' | 'createdAt' | 'seq'>;

export interface StepStartedPayload {
  packKey: string;
  packVersion: string;
  unitKey: string;
  unitVersion: number;
  input: unknown;
}

export interface StepCompletedPayload {
  output: unknown;
  durationMs: number;
}

export interface StepFailedPayload {
  errorCode: string;
  errorMessage: string;
  durationMs: number;
}

export interface StepRetriedPayload {
  fromAttempt: number;
  toAttempt: number;
  errorCode: string;
}

export interface RunFailedPayload {
  errorCode: string;
  errorMessage: string;
  /** Node where the run halted, if any. */
  nodeId?: string;
}

export interface RunFilteredPayload {
  /** Filter node whose conditions did not match, stopping the run. */
  nodeId: string;
  /** Human-readable reason, e.g. "filter conditions not met". */
  reason: string;
}
