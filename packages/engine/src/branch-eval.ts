/**
 * Branch condition evaluator.
 *
 * Evaluates a list of BranchCondition clauses (ANDed together) against
 * resolved values. Used by the walker to determine which branch paths
 * to execute in a router node.
 */
import type { BranchCondition, BranchOperator, BranchPath, Filter } from './graph.js';
import { resolveExpressions, type StepOutputs } from './resolver.js';

// ─── Coercion helpers ─────────────────────────────────────────────────────────
// Values come from two very different places: literals the user typed in the
// builder (always strings) and upstream step outputs (real numbers/booleans/
// objects). Comparisons must bridge those without surprising the user — e.g.
// a numeric output equals a typed "5", but plain strings stay case-sensitive.

/** Stringify any value for text operators (contains/starts_with/…). */
function toStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return '';
  }
}

/** True when `v` is a finite number or a string that cleanly parses as one. */
function isNumericLike(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') {
    const t = v.trim();
    return t !== '' && Number.isFinite(Number(t));
  }
  return false;
}
function toNum(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' ? Number.NaN : Number(t);
  }
  return Number.NaN;
}

/** True when `v` is a boolean or the string "true"/"false". */
function isBoolLike(v: unknown): boolean {
  if (typeof v === 'boolean') return true;
  if (typeof v === 'string') {
    const t = v.trim().toLowerCase();
    return t === 'true' || t === 'false';
  }
  return false;
}
function toBool(v: unknown): boolean {
  return typeof v === 'boolean' ? v : toStr(v).trim().toLowerCase() === 'true';
}

/**
 * Equality that coerces across the string/number/boolean boundary so a typed
 * "5" matches a numeric 5, but two plain strings stay case-sensitive.
 */
function looseEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isNumericLike(a) && isNumericLike(b)) return toNum(a) === toNum(b);
  if (isBoolLike(a) && isBoolLike(b)) return toBool(a) === toBool(b);
  return toStr(a) === toStr(b);
}

/** Compare two values numerically; non-numeric operands never match. */
function compareNum(a: unknown, b: unknown, cmp: (x: number, y: number) => boolean): boolean {
  const x = toNum(a);
  const y = toNum(b);
  if (Number.isNaN(x) || Number.isNaN(y)) return false;
  return cmp(x, y);
}

function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v === '';
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}

/** Build a RegExp from a bare pattern or `/pattern/flags`; null if invalid. */
function toRegExp(pattern: string): RegExp | null {
  try {
    const m = /^\/(.*)\/([a-z]*)$/.exec(pattern);
    return m ? new RegExp(m[1]!, m[2]) : new RegExp(pattern);
  } catch {
    return null;
  }
}

/** Parse the `compareTo` of one_of/not_one_of into a normalized list. */
function toList(compareTo: unknown): string[] {
  const raw = Array.isArray(compareTo) ? compareTo.map(toStr) : toStr(compareTo).split(',');
  return raw.map((s) => s.trim().toLowerCase()).filter((s) => s !== '');
}

/**
 * Evaluate a single condition clause. The `value` and `compareTo` fields
 * have already been resolved (expressions substituted).
 */
export function evaluateCondition(cond: BranchCondition, steps: StepOutputs): boolean {
  const value = resolveExpressions(cond.value, steps);
  const compareTo =
    cond.compareTo !== undefined ? resolveExpressions(cond.compareTo, steps) : undefined;

  switch (cond.operator) {
    case 'equals':
      return looseEquals(value, compareTo);
    case 'not_equals':
      return !looseEquals(value, compareTo);
    case 'greater_than':
      return compareNum(value, compareTo, (x, y) => x > y);
    case 'less_than':
      return compareNum(value, compareTo, (x, y) => x < y);
    case 'greater_than_or_equals':
      return compareNum(value, compareTo, (x, y) => x >= y);
    case 'less_than_or_equals':
      return compareNum(value, compareTo, (x, y) => x <= y);
    case 'contains':
      if (Array.isArray(value)) return value.some((el) => looseEquals(el, compareTo));
      return toStr(value).toLowerCase().includes(toStr(compareTo).toLowerCase());
    case 'not_contains':
      if (Array.isArray(value)) return !value.some((el) => looseEquals(el, compareTo));
      return !toStr(value).toLowerCase().includes(toStr(compareTo).toLowerCase());
    case 'starts_with':
      return toStr(value).toLowerCase().startsWith(toStr(compareTo).toLowerCase());
    case 'ends_with':
      return toStr(value).toLowerCase().endsWith(toStr(compareTo).toLowerCase());
    case 'one_of':
      return toList(compareTo).includes(toStr(value).trim().toLowerCase());
    case 'not_one_of':
      return !toList(compareTo).includes(toStr(value).trim().toLowerCase());
    case 'matches_regex': {
      const re = toRegExp(toStr(compareTo));
      return re ? re.test(toStr(value)) : false;
    }
    case 'not_matches_regex': {
      const re = toRegExp(toStr(compareTo));
      // Invalid pattern → treat as "does not match" (true), so a typo can't
      // accidentally let everything through a "does not match" gate.
      return re ? !re.test(toStr(value)) : true;
    }
    case 'is_empty':
      return isEmptyValue(value);
    case 'is_not_empty':
      return !isEmptyValue(value);
    case 'is_true':
      return (
        value === true ||
        value === 1 ||
        (typeof value === 'string' && value.trim().toLowerCase() === 'true')
      );
    case 'is_false':
      return (
        value === false ||
        value === 0 ||
        (typeof value === 'string' && value.trim().toLowerCase() === 'false')
      );
    default:
      // Unknown operator (e.g. data from a newer schema) — never match rather
      // than throw, so one bad row can't crash a whole run.
      return false;
  }
}

/** Operators whose right-hand `compareTo` must be filled for the row to be usable. */
const NEEDS_COMPARE_TO: ReadonlySet<BranchOperator> = new Set([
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
  'one_of',
  'not_one_of',
  'matches_regex',
  'not_matches_regex',
]);

/** A raw (pre-resolution) field is "blank" when the user hasn't entered anything. */
function isBlankField(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/**
 * A condition is "complete" when the user has actually filled it in: a left
 * operand is always required, and a right operand is required for comparison
 * operators. Incomplete rows are the editor's freshly-added placeholders —
 * they must NOT be evaluated, or a half-built path would match everything.
 */
export function isConditionComplete(cond: BranchCondition): boolean {
  if (isBlankField(cond.value)) return false;
  if (NEEDS_COMPARE_TO.has(cond.operator)) return !isBlankField(cond.compareTo);
  return true;
}

/**
 * Collapse either model into a list of condition groups (OR between groups,
 * AND within a group). The new `conditionGroups` field wins when present;
 * otherwise the legacy flat `conditions[]` is treated as a single group.
 */
function groupsOf(path: BranchPath): BranchCondition[][] {
  if (path.conditionGroups && path.conditionGroups.length > 0) {
    return path.conditionGroups.map((g) => g.conditions);
  }
  if (path.conditions.length > 0) return [path.conditions];
  return [];
}

/**
 * Evaluate a branch path.
 *
 * Logic: (group1.cond1 AND group1.cond2) OR (group2.cond1 AND group2.cond2) …
 *
 * Two distinct "no conditions" states, kept separate on purpose:
 *   - Zero condition rows anywhere  → intentional FALLBACK, always matches.
 *   - Rows exist but are incomplete → the path is still being built, so it
 *     stays DORMANT (matches nothing) instead of silently catching everything.
 */
export function evaluateBranchPath(path: BranchPath, steps: StepOutputs): boolean {
  return evaluateGroups(groupsOf(path), steps);
}

/**
 * Core matcher shared by branch paths and filters: OR between groups, AND
 * within a group.
 *
 *   - Zero condition rows anywhere → pass (a path's fallback / an empty filter
 *     that blocks nothing).
 *   - Rows exist but are incomplete → a group with an incomplete row fails its
 *     AND, so a half-built condition can never become an accidental catch-all.
 */
export function evaluateGroups(groups: BranchCondition[][], steps: StepOutputs): boolean {
  const hasAnyRow = groups.some((g) => g.length > 0);
  if (!hasAnyRow) return true;
  return groups.some(
    (group) =>
      group.length > 0 &&
      group.every((cond) => isConditionComplete(cond) && evaluateCondition(cond, steps)),
  );
}

/**
 * Evaluate a node-level Filter ("only continue if…"). Returns true when the run
 * should proceed. Conditions reference any upstream step's output via
 * `{{ steps.<nodeId>.output.<path> }}` — fully generic across every unit, not
 * tied to any one integration.
 */
export function evaluateFilter(filter: Filter, steps: StepOutputs): boolean {
  const groups = (filter.conditionGroups ?? []).map((g) => g.conditions);
  return evaluateGroups(groups, steps);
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
