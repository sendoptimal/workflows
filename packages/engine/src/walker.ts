import type { KvStore } from '@ncb/sdk';
import type { EventStore } from './event-store.js';
import { executeStep, type UnitResolver } from './executor.js';
import type { FlowGraph, FlowNode } from './graph.js';
import { indexNodes } from './graph.js';
import { resolveExpressions, type StepOutputs } from './resolver.js';
import { selectMatchingPaths } from './branch-eval.js';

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
}

export interface RunFlowResult {
  status: 'succeeded' | 'failed';
  failedNodeId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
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
  });

  if (result.status === 'failed') return result;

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
}

/**
 * Walk a linear chain of nodes starting from `startId`, following `next`
 * pointers. Handles branching recursively when a node has `branches`.
 */
async function walkChain(
  startId: string | undefined,
  ctx: WalkContext,
): Promise<RunFlowResult> {
  let cursor: string | undefined = startId;

  while (cursor !== undefined) {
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
      return { status: 'failed', failedNodeId: null, errorCode: 'engine.unknown_node', errorMessage: msg };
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
        const matched = selectMatchingPaths(node.branches.paths, node.branches.executionType, ctx.stepOutputs);
        for (const branch of matched) {
          const firstChild = branch.nodes[0];
          if (firstChild) {
            const branchResult = await walkChain(firstChild.id, ctx);
            if (branchResult.status === 'failed') return branchResult;
          }
        }
      }
      cursor = node.next;
      continue;
    }

    // --- Execute the node itself ---
    const resolvedInput = resolveExpressions(node.inputs, ctx.stepOutputs);
    const maxAttempts = node.retry?.maxAttempts ?? 1;
    const backoffMs = node.retry?.backoffMs ?? 0;
    let attempt = 0;
    let authRetried = false;
    let lastErrorCode = 'engine.unknown';
    let lastErrorMessage = 'no attempts run';
    let succeeded = false;

    // Load connection if node requires one
    let connection: unknown;
    if (node.connectionId && ctx.connectionLoader) {
      try {
        connection = await ctx.connectionLoader(node.connectionId) ?? undefined;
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
          payload: { errorCode: 'engine.connection_load_failed', errorMessage: msg, nodeId: node.id },
        });
        return { status: 'failed', failedNodeId: node.id, errorCode: 'engine.connection_load_failed', errorMessage: msg };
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
          payload: { fromAttempt: attempt, toAttempt: attempt + 1, errorCode: outcome.errorCode, reason: 'auth_refresh' },
        });
        try {
          connection = await ctx.connectionLoader(node.connectionId) ?? undefined;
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
        outcome.errorCode === 'engine.output_invalid'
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
      await ctx.events.append({
        runId: ctx.runId,
        orgId: ctx.orgId,
        nodeId: null,
        attempt: null,
        type: 'run.failed',
        payload: { errorCode: lastErrorCode, errorMessage: lastErrorMessage, nodeId: node.id },
      });
      return { status: 'failed', failedNodeId: node.id, errorCode: lastErrorCode, errorMessage: lastErrorMessage };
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
          if (branchResult.status === 'failed') return branchResult;
        }
      }
    }

    cursor = node.next;
  }

  return { status: 'succeeded', failedNodeId: null, errorCode: null, errorMessage: null };
}
