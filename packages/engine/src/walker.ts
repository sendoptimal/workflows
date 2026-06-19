import type { KvStore } from '@ncb/sdk';
import type { EventStore } from './event-store.js';
import { executeStep, type UnitResolver } from './executor.js';
import type { FlowGraph, FlowNode } from './graph.js';
import { indexNodes } from './graph.js';
import { resolveExpressions, type StepOutputs } from './resolver.js';
import { selectMatchingPaths, evaluateFilter } from './branch-eval.js';

/**
 * Loads a decrypted connection credential by id. Provided by the host
 * (worker/API) so the engine stays DB-agnostic.
 */
export type ConnectionLoader = (connectionId: string) => Promise<unknown>;

export interface RunFlowArgs {
  runId: string;
  orgId: string;
  graph: FlowGraph;
  triggerInput?: unknown;
  mode?: 'live' | 'test';
  events: EventStore;
  resolver: UnitResolver;
  abortSignal?: AbortSignal;
  /** Loads decrypted connection credentials by id. If absent, steps requiring auth will fail. */
  connectionLoader?: ConnectionLoader;
  /** Flow-scoped KV store (provided by the host). Absent → units get a no-op store. */
  kv?: KvStore;
  /** Test seam: simulate delay between retry attempts without real wall-clock. */
  sleepFn?: (ms: number) => Promise<void>;
  /** Hard per-step backstop forwarded to executeStep. Default applied there. */
  stepTimeoutMs?: number;
  /**
   * Hard wall-clock ceiling for the WHOLE run. When exceeded the in-flight step
   * is cancelled and the run ends in a TERMINAL `failed` (engine.run_deadline_exceeded)
   * — distinct from a shutdown abort, which re-queues to resume. This bounds the
   * worker slot so no single run (deep graph, large/nested loop, a unit that
   * ignores the step timeout) can pin a worker indefinitely. Absent → no deadline.
   */
  runDeadlineMs?: number;
  /**
   * Outputs of steps that already completed successfully in a PRIOR attempt of
   * this run (keyed by nodeId), loaded from durable storage by the host. On a
   * job retry (crash / stall reclaim / shutdown abort) the walker reuses these
   * instead of re-executing the node — so a non-idempotent side effect (send
   * email, create charge) that already succeeded is not repeated. Nodes inside
   * a loop body are deliberately ignored here (their output is overwritten per
   * iteration and can't be safely replayed) — see {@link collectLoopInteriorIds}.
   */
  priorOutputs?: Record<string, unknown>;
}

export interface RunFlowResult {
  status: 'succeeded' | 'failed' | 'filtered' | 'aborted';
  failedNodeId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** Filter node that stopped the run (only set when status === 'filtered'). */
  filteredNodeId?: string | null;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sleep for a retry backoff, but resolve immediately if the worker is shutting
 * down (abort). Without this a step sitting in backoff blocks the drain for the
 * full delay — risking the shutdown grace timer force-killing the process
 * mid-write. On abort the loop re-checks and the next executeStep observes the
 * aborted signal, so the run returns `aborted` to be resumed elsewhere.
 */
async function sleepUnlessAborted(
  ms: number,
  signal: AbortSignal,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  if (ms <= 0 || signal.aborted) return;
  let onAbort!: () => void;
  const aborted = new Promise<void>((resolve) => {
    onAbort = (): void => {
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([sleep(ms), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Collect the ids of every node that lives INSIDE a loop body (recursively,
 * including nested loops/branches within that body). These nodes execute once
 * per iteration with their output overwritten each time, so a persisted output
 * is only ever the last iteration's — it must NOT be replayed on resume. The
 * loop node ITSELF is not interior: its summary output (`{ completed: true }`)
 * is only persisted after the whole loop finishes, so replaying it (and thereby
 * skipping the body) is correct.
 */
function collectLoopInteriorIds(graph: FlowGraph): Set<string> {
  const interior = new Set<string>();
  const markAll = (nodes: readonly FlowNode[]): void => {
    for (const n of nodes) {
      interior.add(n.id);
      if (n.branches) for (const p of n.branches.paths) markAll(p.nodes);
      if (n.loop) markAll(n.loop.nodes);
    }
  };
  const scan = (nodes: readonly FlowNode[]): void => {
    for (const n of nodes) {
      if (n.loop) markAll(n.loop.nodes);
      if (n.branches) for (const p of n.branches.paths) scan(p.nodes);
    }
  };
  scan(graph.nodes);
  return interior;
}

/**
 * Walks the flow graph from `startNodeId`. Per node:
 *   1. resolve `{{ steps.* }}` references against accumulated step outputs
 *   2. attempt 1..N with backoff (per node `retry` config; default 1 attempt)
 *   3. on success → if node has `branches`, evaluate conditions and recurse
 *      into matching sub-chains
 *   4. advance to `node.next` (convergence after branches, or next linear step)
 *   5. on terminal failure → emit `run.failed` and stop
 */
export async function runFlow(args: RunFlowArgs): Promise<RunFlowResult> {
  const sleep = args.sleepFn ?? defaultSleep;
  const shutdownSignal = args.abortSignal ?? new AbortController().signal;
  const mode = args.mode ?? 'live';
  const nodes = indexNodes(args.graph);

  // Run-level deadline: a separate abort source so we can tell a deadline breach
  // (→ terminal failure) apart from a shutdown abort (→ re-queue & resume). The
  // step executor observes whichever fires via the combined signal.
  let deadlineHit = false;
  const deadlineController = new AbortController();
  const deadlineTimer =
    args.runDeadlineMs && args.runDeadlineMs > 0
      ? setTimeout(() => {
          deadlineHit = true;
          deadlineController.abort();
        }, args.runDeadlineMs)
      : undefined;
  deadlineTimer?.unref?.();
  const abortSignal = AbortSignal.any([shutdownSignal, deadlineController.signal]);

  await args.events.append({
    runId: args.runId,
    orgId: args.orgId,
    nodeId: null,
    attempt: null,
    type: 'run.started',
    payload: { triggerInput: args.triggerInput ?? null, mode },
  });

  const stepOutputs: StepOutputs = {};

  // Resume: pre-seed outputs of nodes that already completed in a prior attempt,
  // EXCEPT nodes inside loop bodies (whose persisted output is only the last
  // iteration's and can't be safely replayed). `resumedNodeIds` is exactly the
  // set walkChain will skip-execute and reuse.
  const resumedNodeIds = new Set<string>();
  if (args.priorOutputs) {
    const loopInterior = collectLoopInteriorIds(args.graph);
    for (const [nodeId, output] of Object.entries(args.priorOutputs)) {
      if (loopInterior.has(nodeId)) continue;
      const node = nodes.get(nodeId);
      if (!node) continue; // graph changed between attempts — re-run
      // A loop node may only be skipped on resume if its loop FULLY finished —
      // its durable output is the completion summary ({ count, completed: true })
      // that walkChain persists AFTER the last iteration. A loop interrupted
      // mid-iteration persisted only its early unit output (no `completed`
      // marker), so skipping it would silently drop the unfinished iterations.
      // Re-enter the loop instead (its body nodes are excluded from replay
      // above, so they re-run from the start; non-idempotent loop-body effects
      // need a unit idempotency key — tracked separately).
      if (node.loop) {
        const done =
          typeof output === 'object' &&
          output !== null &&
          (output as { completed?: unknown }).completed === true;
        if (!done) continue;
      }
      // Honor a unit's `replayMode: 're-execute'` — it must observe live state,
      // so never replay it even if it completed before. Resolution may throw
      // (unit gone): leave `reExecute = true` so the node re-runs (and fails
      // cleanly if it's genuinely missing) rather than replaying a stale output.
      let reExecute = true;
      try {
        reExecute = args.resolver.resolve(node).replayMode === 're-execute';
      } catch {
        // unresolved unit — keep reExecute = true
      }
      if (reExecute) continue;
      stepOutputs[nodeId] = output;
      resumedNodeIds.add(nodeId);
    }
  }

  let result: RunFlowResult;
  try {
    result = await walkChain(args.graph.startNodeId, {
      nodes,
      stepOutputs,
      resumedNodeIds,
      triggerNodeId: args.triggerInput !== undefined ? args.graph.startNodeId : undefined,
      triggerInput: args.triggerInput,
      runId: args.runId,
      orgId: args.orgId,
      mode,
      events: args.events,
      resolver: args.resolver,
      connectionLoader: args.connectionLoader,
      kv: args.kv,
      abortSignal,
      isDeadlineExceeded: () => deadlineHit,
      sleep,
      stepTimeoutMs: args.stepTimeoutMs,
    });
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
  }

  // A non-succeeded terminal (failed or filtered) already emitted its own
  // run-level event inside walkChain — don't also mark the run completed.
  if (result.status !== 'succeeded') return result;

  await args.events.append({
    runId: args.runId,
    orgId: args.orgId,
    nodeId: null,
    attempt: null,
    type: 'run.completed',
    payload: {},
  });
  return { status: 'succeeded', failedNodeId: null, errorCode: null, errorMessage: null };
}

interface WalkContext {
  nodes: Map<string, FlowNode>;
  stepOutputs: StepOutputs;
  /** Nodes whose output was reused from a prior attempt — skip re-executing. */
  resumedNodeIds: Set<string>;
  triggerNodeId?: string;
  triggerInput?: unknown;
  runId: string;
  orgId: string;
  mode: 'live' | 'test';
  events: EventStore;
  resolver: UnitResolver;
  connectionLoader?: ConnectionLoader;
  kv?: KvStore;
  abortSignal: AbortSignal;
  /** True once the run-level wall-clock deadline has fired (vs a shutdown abort). */
  isDeadlineExceeded?: () => boolean;
  sleep: (ms: number) => Promise<void>;
  stepTimeoutMs?: number;
}

/**
 * Walk a linear chain of nodes starting from `startId`, following `next`
 * pointers. Handles branching recursively when a node has `branches`.
 */
async function walkChain(startId: string | undefined, ctx: WalkContext): Promise<RunFlowResult> {
  let cursor: string | undefined = startId;
  // Cycle guard, scoped to THIS linear `next` spine. Loops and branch
  // sub-chains recurse via their own walkChain calls (each gets a fresh
  // `visited`), so this only trips on a genuine `next`-pointer cycle
  // (A.next→B, B.next→A) — which would otherwise spin forever, flooding the
  // event store and pinning the worker slot. Loop iteration count is bounded
  // separately by `loop.maxIterations`.
  const visited = new Set<string>();

  while (cursor !== undefined) {
    if (visited.has(cursor)) {
      const msg = `cycle detected: node "${cursor}" revisited via next pointers`;
      await ctx.events.append({
        runId: ctx.runId,
        orgId: ctx.orgId,
        nodeId: null,
        attempt: null,
        type: 'run.failed',
        payload: { errorCode: 'engine.cycle_detected', errorMessage: msg, nodeId: cursor },
      });
      return {
        status: 'failed',
        failedNodeId: cursor,
        errorCode: 'engine.cycle_detected',
        errorMessage: msg,
      };
    }
    visited.add(cursor);

    const node = ctx.nodes.get(cursor);
    if (!node) {
      const msg = `unknown node id "${cursor}"`;
      await ctx.events.append({
        runId: ctx.runId,
        orgId: ctx.orgId,
        nodeId: null,
        attempt: null,
        type: 'run.failed',
        payload: { errorCode: 'engine.unknown_node', errorMessage: msg },
      });
      return {
        status: 'failed',
        failedNodeId: null,
        errorCode: 'engine.unknown_node',
        errorMessage: msg,
      };
    }

    // --- Skip trigger nodes: their output is the trigger payload ---
    if (node.id === ctx.triggerNodeId) {
      ctx.stepOutputs[node.id] = ctx.triggerInput ?? {};
      await ctx.events.append({
        runId: ctx.runId,
        orgId: ctx.orgId,
        nodeId: node.id,
        attempt: 1,
        type: 'step.completed',
        payload: { output: ctx.stepOutputs[node.id], durationMs: 0 },
      });
      // Handle branches on trigger node (unlikely but consistent)
      if (node.branches) {
        const matched = selectMatchingPaths(
          node.branches.paths,
          node.branches.executionType,
          ctx.stepOutputs,
        );
        for (const branch of matched) {
          const firstChild = branch.nodes[0];
          if (firstChild) {
            const branchResult = await walkChain(firstChild.id, ctx);
            if (branchResult.status !== 'succeeded') return branchResult;
          }
        }
      }
      cursor = node.next;
      continue;
    }

    // --- Filter gate: "only continue if…" ---
    // Evaluated before the node runs, against every upstream step's output.
    // A non-match stops the run cleanly (filtered, not failed) — no error, no
    // retry, nothing downstream runs. Generic across all units.
    if (node.filter) {
      const passed = evaluateFilter(node.filter, ctx.stepOutputs);
      if (!passed) {
        const reason = 'filter conditions not met';
        await ctx.events.append({
          runId: ctx.runId,
          orgId: ctx.orgId,
          nodeId: null,
          attempt: null,
          type: 'run.filtered',
          payload: { nodeId: node.id, reason },
        });
        return {
          status: 'filtered',
          failedNodeId: null,
          errorCode: null,
          errorMessage: null,
          filteredNodeId: node.id,
        };
      }
    }

    // --- Resume: this node already completed in a prior attempt ---
    // Reuse its persisted output instead of re-executing (prevents a
    // non-idempotent side effect from firing twice across a job retry). We still
    // walk its branches so any downstream node that did NOT complete last time
    // runs now. A resumed loop node is NOT re-iterated — its summary output is
    // the reused value — so we skip the loop body here.
    if (ctx.resumedNodeIds.has(node.id)) {
      await ctx.events.append({
        runId: ctx.runId,
        orgId: ctx.orgId,
        nodeId: node.id,
        attempt: 1,
        type: 'step.completed',
        payload: { output: ctx.stepOutputs[node.id], durationMs: 0, replayed: true },
      });
      if (node.branches) {
        const matched = selectMatchingPaths(
          node.branches.paths,
          node.branches.executionType,
          ctx.stepOutputs,
        );
        for (const path of matched) {
          if (path.nodes.length > 0) {
            const branchResult = await walkChain(path.nodes[0]!.id, ctx);
            if (branchResult.status !== 'succeeded') return branchResult;
          }
        }
      }
      cursor = node.next;
      continue;
    }

    // --- Execute the node itself ---
    const resolvedInput = resolveExpressions(node.inputs, ctx.stepOutputs);
    // Retry policy: flow-author override on the node wins, else the unit's own
    // declared default, else the platform default of a single attempt. Resolving
    // the unit may throw (unit-not-found) — let executeStep surface that cleanly.
    let unitRetry: { maxAttempts: number; backoffMs?: number } | undefined;
    try {
      unitRetry = ctx.resolver.resolve(node).retry;
    } catch {
      unitRetry = undefined;
    }
    const maxAttempts = node.retry?.maxAttempts ?? unitRetry?.maxAttempts ?? 1;
    const backoffMs = node.retry?.backoffMs ?? unitRetry?.backoffMs ?? 0;
    let attempt = 0;
    let authRetried = false;
    let lastErrorCode = 'engine.unknown';
    let lastErrorMessage = 'no attempts run';
    let succeeded = false;

    // Load connection if node requires one
    let connection: unknown;
    if (node.connectionId && ctx.connectionLoader) {
      try {
        connection = (await ctx.connectionLoader(node.connectionId)) ?? undefined;
      } catch (err) {
        const msg = `failed to load connection ${node.connectionId}: ${err instanceof Error ? err.message : String(err)}`;
        await ctx.events.append({
          runId: ctx.runId,
          orgId: ctx.orgId,
          nodeId: node.id,
          attempt: 1,
          type: 'step.failed',
          payload: { errorCode: 'engine.connection_load_failed', errorMessage: msg, durationMs: 0 },
        });
        await ctx.events.append({
          runId: ctx.runId,
          orgId: ctx.orgId,
          nodeId: null,
          attempt: null,
          type: 'run.failed',
          payload: {
            errorCode: 'engine.connection_load_failed',
            errorMessage: msg,
            nodeId: node.id,
          },
        });
        return {
          status: 'failed',
          failedNodeId: node.id,
          errorCode: 'engine.connection_load_failed',
          errorMessage: msg,
        };
      }
    }

    while (attempt < maxAttempts) {
      attempt += 1;
      const outcome = await executeStep({
        runId: ctx.runId,
        orgId: ctx.orgId,
        node,
        resolvedInput,
        attempt,
        mode: ctx.mode,
        events: ctx.events,
        resolver: ctx.resolver,
        abortSignal: ctx.abortSignal,
        connection,
        kv: ctx.kv,
        timeoutMs: ctx.stepTimeoutMs,
      });
      if (outcome.kind === 'succeeded') {
        ctx.stepOutputs[node.id] = outcome.output;
        succeeded = true;
        break;
      }

      // --- 401 retry: if auth failed and we have a connection loader, reload and retry once ---
      if (
        outcome.errorCode === 'engine.auth_failed' &&
        node.connectionId &&
        ctx.connectionLoader &&
        !authRetried
      ) {
        authRetried = true;
        await ctx.events.append({
          runId: ctx.runId,
          orgId: ctx.orgId,
          nodeId: node.id,
          attempt,
          type: 'step.retried',
          payload: {
            fromAttempt: attempt,
            toAttempt: attempt + 1,
            errorCode: outcome.errorCode,
            reason: 'auth_refresh',
          },
        });
        try {
          connection = (await ctx.connectionLoader(node.connectionId)) ?? undefined;
        } catch {
          // Refresh failed — fall through to normal failure handling
        }
        // Don't count this as a consumed attempt — redo with same attempt number
        attempt -= 1;
        continue;
      }

      lastErrorCode = outcome.errorCode;
      lastErrorMessage = outcome.errorMessage;
      if (
        outcome.errorCode === 'engine.unit_not_found' ||
        outcome.errorCode === 'engine.input_invalid' ||
        outcome.errorCode === 'engine.output_invalid' ||
        // Abort is a cancellation, not a transient error — the signal stays
        // aborted, so retrying would just immediately re-abort. Stop now.
        outcome.errorCode === 'engine.aborted'
      ) {
        break;
      }
      if (attempt < maxAttempts) {
        await ctx.events.append({
          runId: ctx.runId,
          orgId: ctx.orgId,
          nodeId: node.id,
          attempt,
          type: 'step.retried',
          payload: { fromAttempt: attempt, toAttempt: attempt + 1, errorCode: outcome.errorCode },
        });
        await sleepUnlessAborted(backoffMs, ctx.abortSignal, ctx.sleep);
      }
    }

    if (!succeeded) {
      // Abort (worker shutting down) is NOT a business failure: do not emit a
      // terminal run.failed. Return `aborted` so the host re-queues the job;
      // on the next attempt the resume path skips every step that already
      // completed and picks up where this one left off. `onError: 'continue'`
      // must not swallow it — shutdown stops the whole run.
      if (lastErrorCode === 'engine.aborted') {
        // Disambiguate the two abort sources. A run-level DEADLINE breach is a
        // terminal failure (resuming would just blow the same deadline again),
        // so record run.failed and stop. A SHUTDOWN abort is not a business
        // failure: return `aborted` so the host re-queues to resume.
        if (ctx.isDeadlineExceeded?.()) {
          const msg = 'run exceeded its maximum execution time';
          await ctx.events.append({
            runId: ctx.runId,
            orgId: ctx.orgId,
            nodeId: null,
            attempt: null,
            type: 'run.failed',
            payload: {
              errorCode: 'engine.run_deadline_exceeded',
              errorMessage: msg,
              nodeId: node.id,
            },
          });
          return {
            status: 'failed',
            failedNodeId: node.id,
            errorCode: 'engine.run_deadline_exceeded',
            errorMessage: msg,
          };
        }
        return {
          status: 'aborted',
          failedNodeId: node.id,
          errorCode: 'engine.aborted',
          errorMessage: lastErrorMessage,
        };
      }
      // onError: 'continue' — don't halt the run. Record the failure as this
      // step's output (an error envelope) so a downstream router can branch on
      // success vs failure, then proceed to next/branches. The step.failed
      // events were already emitted per attempt for observability.
      if (node.onError === 'continue') {
        ctx.stepOutputs[node.id] = {
          ok: false,
          error: { code: lastErrorCode, message: lastErrorMessage },
        };
        await ctx.events.append({
          runId: ctx.runId,
          orgId: ctx.orgId,
          nodeId: node.id,
          attempt,
          type: 'step.failed',
          payload: { errorCode: lastErrorCode, errorMessage: lastErrorMessage, continued: true },
        });
      } else {
        await ctx.events.append({
          runId: ctx.runId,
          orgId: ctx.orgId,
          nodeId: null,
          attempt: null,
          type: 'run.failed',
          payload: { errorCode: lastErrorCode, errorMessage: lastErrorMessage, nodeId: node.id },
        });
        return {
          status: 'failed',
          failedNodeId: node.id,
          errorCode: lastErrorCode,
          errorMessage: lastErrorMessage,
        };
      }
    }

    // --- Handle loop (for-each over an array) ---
    if (node.loop) {
      const loopResult = await runLoop(node, ctx);
      if (loopResult.status !== 'succeeded') return loopResult;
      // Persist the loop's completion summary as this node's DURABLE output.
      // runLoop set ctx.stepOutputs[node.id] = { count, completed: true } in
      // memory; without writing it, the node's persisted RunStep.output stays
      // the early unit output and a resume can't distinguish a finished loop
      // from one interrupted mid-iteration. Emitting step.completed here upserts
      // the summary so resume skips a finished loop and re-enters an unfinished
      // one (see the `node.loop` resume guard above).
      await ctx.events.append({
        runId: ctx.runId,
        orgId: ctx.orgId,
        nodeId: node.id,
        attempt,
        type: 'step.completed',
        payload: { output: ctx.stepOutputs[node.id], durationMs: 0, loopSummary: true },
      });
    }

    // --- Handle branches (router) ---
    if (node.branches) {
      const matched = selectMatchingPaths(
        node.branches.paths,
        node.branches.executionType,
        ctx.stepOutputs,
      );

      for (const path of matched) {
        if (path.nodes.length > 0) {
          const firstNodeId = path.nodes[0]!.id;
          const branchResult = await walkChain(firstNodeId, ctx);
          if (branchResult.status !== 'succeeded') return branchResult;
        }
      }
    }

    cursor = node.next;
  }

  return { status: 'succeeded', failedNodeId: null, errorCode: null, errorMessage: null };
}

/**
 * Run a node's loop: resolve `items` to an array and execute the inline
 * sub-chain once per item. Each iteration overwrites the loop node's output
 * with `{ item, index, count, isFirst, isLast }` so sub-chain nodes can
 * reference `{{ steps.<loopId>.output.item }}`. After the loop the node's
 * output becomes `{ count, completed: true }`.
 *
 * A failed or filtered iteration propagates up and stops the whole run, exactly
 * like a branch sub-chain.
 */
async function runLoop(node: FlowNode, ctx: WalkContext): Promise<RunFlowResult> {
  const loop = node.loop!;
  const itemsRaw = resolveExpressions(loop.items, ctx.stepOutputs);

  // null/undefined → zero iterations (nothing to do, not an error). A non-array,
  // non-nullish value is a genuine misconfiguration — fail loudly.
  let items: unknown[];
  if (itemsRaw === null || itemsRaw === undefined) {
    items = [];
  } else if (Array.isArray(itemsRaw)) {
    items = itemsRaw;
  } else {
    const msg = `loop node "${node.id}" expected an array for items, got ${typeof itemsRaw}`;
    await ctx.events.append({
      runId: ctx.runId,
      orgId: ctx.orgId,
      nodeId: null,
      attempt: null,
      type: 'run.failed',
      payload: { errorCode: 'engine.loop_invalid_items', errorMessage: msg, nodeId: node.id },
    });
    return {
      status: 'failed',
      failedNodeId: node.id,
      errorCode: 'engine.loop_invalid_items',
      errorMessage: msg,
    };
  }

  const count = Math.min(items.length, loop.maxIterations);
  const firstChild = loop.nodes[0];

  for (let i = 0; i < count; i++) {
    ctx.stepOutputs[node.id] = {
      item: items[i],
      index: i,
      count,
      isFirst: i === 0,
      isLast: i === count - 1,
    };
    if (firstChild) {
      const iter = await walkChain(firstChild.id, ctx);
      if (iter.status !== 'succeeded') return iter;
    }
  }

  // Replace the per-item output with a summary for any downstream step.
  ctx.stepOutputs[node.id] = { count, completed: true };
  return { status: 'succeeded', failedNodeId: null, errorCode: null, errorMessage: null };
}
