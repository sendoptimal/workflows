/**
 * Helpers for the `{{ steps.<nodeId>.output.<dot.path> }}` expression
 * tokens used in unit inputs. Mirrors the parser in `@ncb/engine/resolver`.
 *
 * `parseToken` recognises an entire-string expression so the UI can show a
 * single chip; mixed strings fall back to literal text editing.
 */

const TOKEN_RE = /^\s*\{\{\s*steps\.([A-Za-z0-9_-]+)\.output((?:\.[A-Za-z0-9_]+)*)\s*\}\}\s*$/;

export interface ParsedExpression {
  nodeId: string;
  path: string; // dot.separated, no leading dot, may be empty
}

export function parseToken(s: string): ParsedExpression | null {
  const m = TOKEN_RE.exec(s);
  if (!m) return null;
  const nodeId = m[1] ?? '';
  const dotPath = m[2] ?? '';
  return { nodeId, path: dotPath.startsWith('.') ? dotPath.slice(1) : dotPath };
}

export function formatToken(nodeId: string, path: string): string {
  return path ? `{{ steps.${nodeId}.output.${path} }}` : `{{ steps.${nodeId}.output }}`;
}

export function isExpression(v: unknown): v is string {
  return typeof v === 'string' && parseToken(v) !== null;
}

/**
 * Walk an arbitrary JSON value and produce flat dotted paths to leaves.
 * Used by the variable picker to enumerate `steps.X.output.*` references
 * once a node has been test-run.
 */
export function flattenPaths(value: unknown, prefix = ''): { path: string; value: unknown }[] {
  if (value === null || typeof value !== 'object') {
    return [{ path: prefix, value }];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return [{ path: prefix, value: [] }];
    // First sample item gives schema; arrays are awkward in dot-path syntax,
    // so we just show the array itself + a hint via "[0]" pseudo-key.
    return [
      { path: prefix, value },
      ...flattenPaths(value[0], prefix ? `${prefix}.0` : '0'),
    ];
  }
  const out: { path: string; value: unknown }[] = [];
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const next = prefix ? `${prefix}.${k}` : k;
    out.push(...flattenPaths(v, next));
  }
  return out;
}

export function previewValue(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return '—';
  if (typeof v === 'string') return v.length > 40 ? `${v.slice(0, 40)}…` : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${String(v.length)} items]`;
  return '{…}';
}
