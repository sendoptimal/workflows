'use client';

import { useState } from 'react';
import { cn } from '../../lib/cn';
import type {
  BranchConditionDraft,
  BranchesDraft,
  BranchPathDraft,
  ConditionGroupDraft,
  NodeDraft,
  TestSample,
} from '../../lib/flow-types';
import { ExpressionInput } from './ExpressionInput';

const OPERATORS: {
  value: BranchConditionDraft['operator'];
  label: string;
  needsCompareTo: boolean;
  hint?: string;
}[] = [
  { value: 'equals',                 label: 'equals',              needsCompareTo: true },
  { value: 'not_equals',             label: 'does not equal',      needsCompareTo: true },
  { value: 'contains',               label: 'contains',            needsCompareTo: true },
  { value: 'not_contains',           label: 'does not contain',    needsCompareTo: true },
  { value: 'starts_with',            label: 'starts with',         needsCompareTo: true },
  { value: 'ends_with',              label: 'ends with',           needsCompareTo: true },
  { value: 'one_of',                 label: 'is one of',           needsCompareTo: true, hint: 'comma-separated: gmail.com, yahoo.com' },
  { value: 'not_one_of',             label: 'is not one of',       needsCompareTo: true, hint: 'comma-separated list' },
  { value: 'greater_than',           label: '>',                   needsCompareTo: true },
  { value: 'less_than',              label: '<',                   needsCompareTo: true },
  { value: 'greater_than_or_equals', label: '≥',                   needsCompareTo: true },
  { value: 'less_than_or_equals',    label: '≤',                   needsCompareTo: true },
  { value: 'is_empty',               label: 'is empty',            needsCompareTo: false },
  { value: 'is_not_empty',           label: 'is not empty',        needsCompareTo: false },
  { value: 'is_true',                label: 'is true',             needsCompareTo: false },
  { value: 'is_false',               label: 'is false',            needsCompareTo: false },
];

const randomId = () => `g_${Math.random().toString(36).slice(2, 8)}`;

/** Migrate a path that only has flat `conditions[]` into the new group model. */
function toGroups(path: BranchPathDraft): ConditionGroupDraft[] {
  if (path.conditionGroups && path.conditionGroups.length > 0) return path.conditionGroups;
  if (path.conditions.length === 0) return [];
  return [{ id: randomId(), conditions: path.conditions }];
}

interface BranchConditionEditorProps {
  branches: BranchesDraft;
  onChange: (next: BranchesDraft) => void;
  upstream: NodeDraft[];
  samples: Record<string, TestSample>;
}

export function BranchConditionEditor({
  branches,
  onChange,
  upstream,
  samples,
}: BranchConditionEditorProps): React.ReactElement {
  const [expandedPath, setExpandedPath] = useState<string | null>(
    branches.paths[0]?.id ?? null,
  );

  const updatePath = (pathId: string, updater: (p: BranchPathDraft) => BranchPathDraft) => {
    onChange({
      ...branches,
      paths: branches.paths.map((p) => (p.id === pathId ? updater(p) : p)),
    });
  };

  return (
    <div className="space-y-3">
      {/* Clean single-line hint — fx button opens the full variable picker with step numbers */}
      {upstream.length > 0 ? (
        <p className="text-[11px] text-muted-foreground">
          Use the{' '}
          <span className="inline-flex items-center rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-primary">
            fx
          </span>{' '}
          button on any field to pick data from{' '}
          <span className="font-semibold text-foreground">
            {upstream.length} previous step{upstream.length !== 1 ? 's' : ''}
          </span>.
        </p>
      ) : null}

      {/* Execution mode */}
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-foreground">Mode:</span>
        <select
          className="rounded-md border border-border bg-card px-2 py-1 text-xs"
          value={branches.executionType}
          onChange={(e) =>
            onChange({ ...branches, executionType: e.target.value as 'first_match' | 'all_match' })
          }
        >
          <option value="first_match">Run first matching path</option>
          <option value="all_match">Run all matching paths</option>
        </select>
      </div>

      {/* Paths */}
      {branches.paths.map((path, pi) => {
        const expanded = expandedPath === path.id;
        const groups = toGroups(path);
        const isFallback = groups.length === 0 || groups.every((g) => g.conditions.length === 0);
        const totalConditions = groups.reduce((s, g) => s + g.conditions.length, 0);

        return (
          <div
            key={path.id}
            className={cn(
              'rounded-xl border bg-card transition-shadow',
              expanded ? 'border-violet-300 shadow-sm ring-1 ring-violet-100' : 'border-border',
            )}
          >
            {/* Path header */}
            <button
              type="button"
              className="flex w-full items-center justify-between px-3 py-2.5"
              onClick={() => setExpandedPath(expanded ? null : path.id)}
            >
              <span className="flex items-center gap-2">
                <span className={cn(
                  'grid h-5 w-5 place-items-center rounded text-[10px] font-bold',
                  isFallback ? 'bg-muted text-muted-foreground' : 'bg-violet-100 text-violet-700',
                )}>
                  {String(pi + 1)}
                </span>
                <input
                  className="w-28 border-none bg-transparent p-0 text-xs font-semibold text-foreground focus:outline-none"
                  value={path.name}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => updatePath(path.id, (p) => ({ ...p, name: e.target.value }))}
                />
              </span>
              <span className="flex items-center gap-2 text-[10px] text-muted-foreground">
                {isFallback ? 'else — always runs' : `${String(groups.length)} group${groups.length !== 1 ? 's' : ''}, ${String(totalConditions)} condition${totalConditions !== 1 ? 's' : ''}`}
                <svg className={cn('h-3 w-3 transition-transform', expanded && 'rotate-180')} fill="none" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" d="M2 4l4 4 4-4" />
                </svg>
              </span>
            </button>

            {expanded ? (
              <div className="border-t border-border px-3 py-3 space-y-3">
                {/* OR groups */}
                {groups.map((group, gi) => (
                  <div key={group.id}>
                    {gi > 0 ? (
                      <div className="flex items-center gap-2 py-1">
                        <div className="h-px flex-1 bg-border" />
                        <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-bold uppercase text-muted-foreground">
                          OR
                        </span>
                        <div className="h-px flex-1 bg-border" />
                      </div>
                    ) : null}

                    <div className="rounded-lg border border-border bg-muted/20 p-2 space-y-2">
                      <p className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground/60">
                        Group {gi + 1} — all must match (AND)
                      </p>

                      {group.conditions.map((cond, ci) => (
                        <ConditionRow
                          key={ci}
                          condition={cond}
                          upstream={upstream}
                          samples={samples}
                          isFirst={ci === 0}
                          onChange={(next) => {
                            const newGroups = groups.map((g, gIdx) =>
                              gIdx === gi
                                ? { ...g, conditions: g.conditions.map((c, j) => (j === ci ? next : c)) }
                                : g,
                            );
                            updatePath(path.id, (p) => ({ ...p, conditionGroups: newGroups, conditions: [] }));
                          }}
                          onRemove={() => {
                            const newGroups = groups
                              .map((g, gIdx) =>
                                gIdx === gi ? { ...g, conditions: g.conditions.filter((_, j) => j !== ci) } : g,
                              )
                              .filter((g) => g.conditions.length > 0 || groups.length === 1);
                            updatePath(path.id, (p) => ({ ...p, conditionGroups: newGroups.length ? newGroups : [], conditions: [] }));
                          }}
                        />
                      ))}

                      <button
                        type="button"
                        onClick={() => {
                          const newGroups = groups.map((g, gIdx) =>
                            gIdx === gi
                              ? { ...g, conditions: [...g.conditions, { value: '', operator: 'equals' as const, compareTo: '' }] }
                              : g,
                          );
                          updatePath(path.id, (p) => ({ ...p, conditionGroups: newGroups, conditions: [] }));
                        }}
                        className="text-[11px] font-medium text-violet-600 hover:text-violet-800"
                      >
                        + AND condition
                      </button>
                    </div>
                  </div>
                ))}

                {/* Add OR group */}
                <button
                  type="button"
                  onClick={() => {
                    const newGroups = [...groups, { id: randomId(), conditions: [{ value: '', operator: 'equals' as const, compareTo: '' }] }];
                    updatePath(path.id, (p) => ({ ...p, conditionGroups: newGroups, conditions: [] }));
                  }}
                  className="w-full rounded-lg border border-dashed border-violet-200 py-1.5 text-center text-[11px] font-medium text-violet-500 transition-colors hover:border-violet-400 hover:text-violet-700"
                >
                  + OR group <span className="text-violet-400">(any of these also matches)</span>
                </button>

                {/* Remove path */}
                {branches.paths.length > 1 ? (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ ...branches, paths: branches.paths.filter((p) => p.id !== path.id) })
                    }
                    className="text-[11px] text-destructive/60 hover:text-destructive"
                  >
                    Remove this path
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}

      {/* Add path */}
      <button
        type="button"
        onClick={() => {
          const newPath: BranchPathDraft = {
            id: randomId(),
            name: `Path ${String(branches.paths.length + 1)}`,
            conditionGroups: [{ id: randomId(), conditions: [{ value: '', operator: 'equals', compareTo: '' }] }],
            conditions: [],
            nodes: [],
          };
          onChange({ ...branches, paths: [...branches.paths, newPath] });
        }}
        className="w-full rounded-xl border border-dashed border-border py-2 text-center text-[11px] font-medium text-muted-foreground transition-colors hover:border-violet-300 hover:text-violet-600"
      >
        + Add path
      </button>
    </div>
  );
}

// ─── Condition Row ─────────────────────────────────────────────────────────────

function ConditionRow({
  condition,
  upstream,
  samples,
  isFirst,
  onChange,
  onRemove,
}: {
  condition: BranchConditionDraft;
  upstream: NodeDraft[];
  samples: Record<string, TestSample>;
  isFirst: boolean;
  onChange: (next: BranchConditionDraft) => void;
  onRemove: () => void;
}) {
  const opMeta = OPERATORS.find((o) => o.value === condition.operator) ?? OPERATORS[0]!;

  return (
    <div className="space-y-1.5">
      {!isFirst ? (
        <span className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground/50">AND</span>
      ) : null}
      <div className="flex items-start gap-1.5">
        {/* Value (left side — pick upstream data) */}
        <div className="flex-1 min-w-0">
          <ExpressionInput
            value={typeof condition.value === 'string' ? condition.value : JSON.stringify(condition.value ?? '')}
            onChange={(v) => onChange({ ...condition, value: v })}
            upstream={upstream}
            samples={samples}
            placeholder="Field (use fx to pick)"
          />
        </div>

        {/* Operator */}
        <select
          className="h-[34px] shrink-0 rounded-md border border-border bg-card px-1.5 text-[11px] text-foreground"
          value={condition.operator}
          onChange={(e) => onChange({ ...condition, operator: e.target.value as BranchConditionDraft['operator'] })}
        >
          {OPERATORS.map((op) => (
            <option key={op.value} value={op.value}>{op.label}</option>
          ))}
        </select>

        {/* Compare to (right side) */}
        {opMeta.needsCompareTo ? (
          <div className="flex-1 min-w-0">
            <ExpressionInput
              value={typeof condition.compareTo === 'string' ? condition.compareTo : JSON.stringify(condition.compareTo ?? '')}
              onChange={(v) => onChange({ ...condition, compareTo: v })}
              upstream={upstream}
              samples={samples}
              placeholder={opMeta.hint ?? 'Value'}
            />
            {opMeta.hint ? (
              <p className="mt-0.5 text-[10px] text-muted-foreground/60">{opMeta.hint}</p>
            ) : null}
          </div>
        ) : null}

        {/* Remove */}
        <button
          type="button"
          onClick={onRemove}
          className="mt-0.5 grid h-[34px] w-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          aria-label="Remove condition"
        >
          <svg viewBox="0 0 12 12" className="h-3 w-3" fill="currentColor">
            <path d="M3.17 3.17a.75.75 0 0 1 1.06 0L6 4.94l1.77-1.77a.75.75 0 1 1 1.06 1.06L7.06 6l1.77 1.77a.75.75 0 1 1-1.06 1.06L6 7.06 4.23 8.83a.75.75 0 0 1-1.06-1.06L4.94 6 3.17 4.23a.75.75 0 0 1 0-1.06Z" />
          </svg>
        </button>
      </div>
    </div>
  );
}
