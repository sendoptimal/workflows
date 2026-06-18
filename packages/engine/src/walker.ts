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
}

export interface RunFlowResult {
  status: 'succeeded' | 'failed' | 'filtered';
  failedNodeId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** Filter node that stopped the run (only set when status === 'filtered'). */
  filteredNodeId?: string | null;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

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
  const abortSignal = args.abortSignal ?? new AbortController().signal;
  const mode = args.mode ?? 'live';
  const nodes = indexNodes(args.graph);

  await args.events.append({
    runId: args.runId,
    orgId: args.orgId,
    nodeId: null,
    attempt: null,
    type: 'run.started',
    payload: { triggerInput: args.triggerInput ?? null, mode },
  });

  const stepOutputs: StepOutputs = {};

  const result = await walkChain(args.graph.startNodeId, {
    nodes,
    stepOutputs,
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
    sleep,
    stepTimeoutMs: args.stepTimeoutMs,
  });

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
        if (backoffMs > 0) await ctx.sleep(backoffMs);
      }
    }

    if (!succeeded) {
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
