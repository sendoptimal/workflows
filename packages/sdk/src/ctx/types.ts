import type { z } from 'zod';
import type { Logger } from './logger.js';
import type { SafeFetch } from './fetch.js';

export type RunMode = 'live' | 'test';

/** Per-flow key/value scratch store (engine-backed; namespaced to flow_id). */
export interface KvStore {
  get: <T = unknown>(key: string) => Promise<T | null>;
  set: (key: string, value: unknown, opts?: { ttlSeconds?: number }) => Promise<void>;
  del: (key: string) => Promise<void>;
}

export interface UsageRecord {
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  taskCount?: number;
  model?: string;
}

export interface WaitForOptions {
  /** Logical event name; another flow or external producer resumes the run when emitted. */
  eventName: string;
  /** TTL in ms — if no event arrives by then, the step fails with a `wait.timeout` error. */
  ttlMs: number;
}

/** Suspends the current step and releases the worker. The engine throws to abort. */
export interface Suspender {
  waitFor: (opts: WaitForOptions) => Promise<never>;
  sleep: (durationMs: number) => Promise<never>;
}

/**
 * The single object every unit's `run()` receives. Anything a unit can do
 * outside its own pure logic flows through here — this is the security and
 * observability boundary.
 *
 * `TInput` is inferred from the unit's `inputs` zod schema.
 * `TConnection` is the (decrypted) connection payload type when the unit declares `auth`.
 */
export interface RunContext<TInput = unknown, TConnection = undefined> {
  inputs: TInput;
  connection: TConnection;

  runId: string;
  stepId: string;
  /** Stable node id from the flow graph (matches RunStep.nodeId). */
  nodeId: string;
  attempt: number;
  mode: RunMode;
  /** Deterministic key derived from (runId, stepId, attempt). Pass to external APIs. */
  idempotencyKey: string;

  logger: Logger;
  fetch: SafeFetch;
  kv: KvStore;

  /** Records metered usage (LLM tokens, task counts) into `usage_events`. */
  recordUsage: (usage: UsageRecord) => void;

  /** Suspended-run helpers. Calling these aborts the step; the engine resumes later. */
  waitFor: Suspender['waitFor'];
  sleep: Suspender['sleep'];

  /** Aborted when the worker receives SIGTERM or the run is cancelled. */
  abortSignal: AbortSignal;

  /** Stream a structured log event tied to this step (in addition to logger.*). */
  emit: (
    level: 'debug' | 'info' | 'warn' | 'error',
    msg: string,
    meta?: Record<string, unknown>,
  ) => void;
}

/** Helper to extract the inferred input type from a zod schema. */
export type InferInput<I extends z.ZodTypeAny> = z.infer<I>;
export type InferOutput<O extends z.ZodTypeAny> = z.infer<O>;
