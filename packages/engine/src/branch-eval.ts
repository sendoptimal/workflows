/**
 * Branch condition evaluator.
 *
 * Evaluates a list of BranchCondition clauses (ANDed together) against
 * resolved values. Used by the walker to determine which branch paths
 * to execute in a router node.
 */
import type { BranchCondition, BranchPath } from './graph.js';
import { resolveExpressions, type StepOutputs } from './resolver.js';

/**
 * Evaluate a single condition clause. The `value` and `compareTo` fields
 * have already been resolved (expressions substituted).
 */
export function evaluateCondition(cond: BranchCondition, steps: StepOutputs): boolean {
  const value = resolveExpressions(cond.value, steps);
  const compareTo = cond.compareTo !== undefined ? resolveExpressions(cond.compareTo, steps) : undefined;

  switch (cond.operator) {
    case 'equals':
      return value === compareTo;
    case 'not_equals':
      return value !== compareTo;
    case 'greater_than':
      return Number(value) > Number(compareTo);
    case 'less_than':
      return Number(value) < Number(compareTo);
    case 'greater_than_or_equals':
      return Number(value) >= Number(compareTo);
    case 'less_than_or_equals':
      return Number(value) <= Number(compareTo);
    case 'contains':
      if (typeof value === 'string' && typeof compareTo === 'string') {
        return value.toLowerCase().includes(compareTo.toLowerCase());
      }
      if (Array.isArray(value)) return value.includes(compareTo);
      return false;
    case 'not_contains':
      if (typeof value === 'string' && typeof compareTo === 'string') {
        return !value.toLowerCase().includes(compareTo.toLowerCase());
      }
      if (Array.isArray(value)) return !value.includes(compareTo);
      return true;
    case 'starts_with':
      return typeof value === 'string' && typeof compareTo === 'string' &&
        value.toLowerCase().startsWith(compareTo.toLowerCase());
    case 'ends_with':
      return typeof value === 'string' && typeof compareTo === 'string' &&
        value.toLowerCase().endsWith(compareTo.toLowerCase());
    case 'one_of': {
      const list = typeof compareTo === 'string'
        ? compareTo.split(',').map((s) => s.trim().toLowerCase())
        : [];
      return list.includes(String(value ?? '').toLowerCase());
    }
    case 'not_one_of': {
      const list = typeof compareTo === 'string'
        ? compareTo.split(',').map((s) => s.trim().toLowerCase())
        : [];
      return !list.includes(String(value ?? '').toLowerCase());
    }
    case 'is_empty':
      return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
    case 'is_not_empty':
      return value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0);
    case 'is_true':
      return value === true || value === 'true' || value === 1;
    case 'is_false':
      return value === false || value === 'false' || value === 0;
  }
}

/**
 * Evaluate a branch path.
 *
 * Logic: (group1.cond1 AND group1.cond2) OR (group2.cond1 AND group2.cond2) …
 *
 * If `conditionGroups` is present (new model), use group OR/AND logic.
 * Falls back to flat `conditions[]` (AND-only, legacy model).
 * Empty groups / empty conditions = fallback (always matches).
 */
export function evaluateBranchPath(path: BranchPath, steps: StepOutputs): boolean {
  // New model: groups ORed, conditions within each group ANDed
  if (path.conditionGroups && path.conditionGroups.length > 0) {
    const nonEmpty = path.conditionGroups.filter((g) => g.conditions.length > 0);
    if (nonEmpty.length === 0) return true; // all groups empty = fallback
    return nonEmpty.some((group) =>
      group.conditions.every((cond) => evaluateCondition(cond, steps)),
    );
  }
  // Legacy flat AND model
  if (path.conditions.length === 0) return true;
  return path.conditions.every((cond) => evaluateCondition(cond, steps));
}

/**
 * Given a router's paths and execution type, return the paths that should execute.
 */
export function selectMatchingPaths(
  paths: readonly BranchPath[],
  executionType: 'first_match' | 'all_match',
  steps: StepOutputs,
): BranchPath[] {
  const matched: BranchPath[] = [];
  for (const path of paths) {
    if (evaluateBranchPath(path, steps)) {
      matched.push(path);
      if (executionType === 'first_match') break;
    }
  }
  return matched;
}
