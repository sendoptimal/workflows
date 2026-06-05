import { z } from 'zod';

/**
 * Canonical flow-graph schema.
 *
 * Supports both linear chains (`next` pointer) and conditional branching
 * (`branches` array). A node with `branches` is a Router — the engine
 * evaluates each branch condition and executes matching sub-chains before
 * advancing to `next` (the convergence point).
 *
 * `inputs` is an arbitrary JSON tree; any string within it may contain
 * `{{ steps.<nodeId>.output.<dotPath> }}` references that the resolver
 * substitutes before the unit runs.
 */

const JsonScalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export type JsonValue = z.infer<typeof JsonScalar> | { [k: string]: JsonValue } | JsonValue[];

const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([JsonScalar, z.array(JsonValueSchema), z.record(z.string(), JsonValueSchema)]),
);

export { JsonValueSchema };

export const RetryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(10),
  backoffMs: z.number().int().min(0).default(0),
});
export type RetryPolicy = z.infer<typeof RetryPolicySchema>;

/** Condition operators for branch evaluation. */
export const BranchOperator = z.enum([
  'equals',
  'not_equals',
  'greater_than',
  'less_than',
  'greater_than_or_equals',
  'less_than_or_equals',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'one_of',       // compareTo = comma-separated list of values
  'not_one_of',
  'is_empty',
  'is_not_empty',
  'is_true',
  'is_false',
]);
export type BranchOperator = z.infer<typeof BranchOperator>;

/** A single condition clause: value <op> compareTo. */
export const BranchConditionSchema = z.object({
  value: JsonValueSchema,
  operator: BranchOperator,
  compareTo: JsonValueSchema.optional(),
});
export type BranchCondition = z.infer<typeof BranchConditionSchema>;

/**
 * A condition group — all conditions inside are ANDed.
 * Multiple groups are ORed together.
 * Empty group array = fallback (always matches).
 *
 * Example: (email ends_with @gmail.com AND status = active)
 *       OR (source = referral)
 */
export const ConditionGroupSchema = z.object({
  id: z.string().min(1),
  /** All conditions in this group must match (AND logic). */
  conditions: z.array(BranchConditionSchema).default([]),
});
export type ConditionGroup = z.infer<typeof ConditionGroupSchema>;

/** A branch path within a router node. */
export const BranchPathSchema: z.ZodType<BranchPath> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    /**
     * Condition groups (OR logic between groups, AND within each group).
     * Empty array = fallback (always matches).
     * @legacy `conditions` (flat AND) is still accepted for backwards compat.
     */
    conditionGroups: z.array(ConditionGroupSchema).optional(),
    /** @deprecated Use conditionGroups. Kept for backwards compat. */
    conditions: z.array(BranchConditionSchema).default([]),
    /** Inline sub-chain of nodes to execute if this branch matches. */
    nodes: z.array(FlowNodeSchema).default([]),
  }),
);

export interface BranchPath {
  id: string;
  name: string;
  conditionGroups?: ConditionGroup[];
  conditions: BranchCondition[];
  nodes: FlowNode[];
}

/** Router configuration on a node. */
export const BranchesSchema = z.object({
  /** first_match: execute first matching branch. all_match: execute all matching. */
  executionType: z.enum(['first_match', 'all_match']).default('first_match'),
  paths: z.array(BranchPathSchema).min(1),
});
export type Branches = z.infer<typeof BranchesSchema>;

export const FlowNodeSchema: z.ZodType<FlowNode> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    packKey: z.string().min(1),
    packVersion: z.string().min(1),
    unitKey: z.string().min(1),
    unitVersion: z.number().int().positive().optional(),
    displayName: z.string().optional(),
    category: z.string().optional(),
    /** Connection (credential) id the engine resolves and injects as `ctx.connection`. */
    connectionId: z.string().uuid().optional(),
    inputs: JsonValueSchema.default({}),
    next: z.string().optional(),
    retry: RetryPolicySchema.optional(),
    /** Present on router nodes — defines conditional branch paths. */
    branches: BranchesSchema.optional(),
  }),
);

export interface FlowNode {
  id: string;
  packKey: string;
  packVersion: string;
  unitKey: string;
  unitVersion?: number;
  displayName?: string;
  category?: string;
  connectionId?: string;
  inputs: JsonValue;
  next?: string;
  retry?: RetryPolicy;
  branches?: Branches;
}

export const FlowGraphSchema = z.object({
  startNodeId: z.string().min(1),
  nodes: z.array(FlowNodeSchema).min(1),
});
export type FlowGraph = z.infer<typeof FlowGraphSchema>;

/**
 * Index all nodes in a graph (including nodes nested inside branches)
 * into a flat Map for quick lookup. Validates no duplicate IDs.
 */
export function indexNodes(graph: FlowGraph): Map<string, FlowNode> {
  const map = new Map<string, FlowNode>();
  function addNodes(nodes: readonly FlowNode[]): void {
    for (const n of nodes) {
      if (map.has(n.id)) throw new Error(`duplicate node id "${n.id}"`);
      map.set(n.id, n);
      if (n.branches) {
        for (const path of n.branches.paths) {
          addNodes(path.nodes);
        }
      }
    }
  }
  addNodes(graph.nodes);
  if (!map.has(graph.startNodeId)) {
    throw new Error(`startNodeId "${graph.startNodeId}" not in nodes`);
  }
  return map;
}
