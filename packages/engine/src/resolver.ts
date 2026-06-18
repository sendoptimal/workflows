/**
 * Minimal expression resolver for engine MVP.
 *
 * Recognises `{{ steps.<nodeId>.output[.<dot.path>] }}` inside any string
 * within the input JSON tree.
 *
 * A string that is *entirely* one expression returns the raw upstream value
 * (preserving numbers, booleans, objects). An interpolated string returns
 * the substituted string, with non-string values JSON-stringified.
 *
 * JSONata, conditionals, filters, arithmetic — deferred to a later slice.
 */

export type StepOutputs = Record<string, unknown>;

const NODE_RE = '[A-Za-z0-9_-]+';
const PATH_RE = '(?:\\.[A-Za-z0-9_]+)*';
const SINGLE = new RegExp(
  `^\\s*\\{\\{\\s*steps\\.(${NODE_RE})\\.output(${PATH_RE})\\s*\\}\\}\\s*$`,
);
const ANY = new RegExp(`\\{\\{\\s*steps\\.(${NODE_RE})\\.output(${PATH_RE})\\s*\\}\\}`, 'g');

export function resolveExpressions(value: unknown, steps: StepOutputs): unknown {
  if (typeof value === 'string') return resolveString(value, steps);
  if (Array.isArray(value)) return value.map((v) => resolveExpressions(v, steps));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveExpressions(v, steps);
    }
    return out;
  }
  return value;
}

function resolveString(s: string, steps: StepOutputs): unknown {
  const m = SINGLE.exec(s);
  if (m) {
    return pluck(steps[m[1]!], m[2]);
  }
  return s.replace(ANY, (_, nodeId: string, dotPath: string) => {
    const v = pluck(steps[nodeId], dotPath);
    if (v === undefined || v === null) return '';
    return typeof v === 'string' ? v : JSON.stringify(v);
  });
}

function pluck(root: unknown, dotPath: string | undefined): unknown {
  if (root === undefined) return undefined;
  if (!dotPath) return root;
  const parts = dotPath.split('.').filter((p) => p.length > 0);
  let cur: unknown = root;
  for (const part of parts) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}
