'use client';

import { useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { flattenPaths, formatToken, previewValue } from '../../lib/expression';
import { humanizeKey } from '../../lib/humanize';
import type { NodeDraft, TestSample } from '../../lib/flow-types';

interface VariablePickerProps {
  upstream: NodeDraft[];
  samples: Record<string, TestSample>;
  onPick: (token: string) => void;
  onClose: () => void;
}

export function VariablePicker({ upstream, samples, onPick, onClose }: VariablePickerProps) {
  const [q, setQ] = useState('');

  // Build grouped rows — one group per upstream step
  const groups = useMemo(() => {
    return upstream.map((n, i) => {
      const s = samples[n.id];
      const fields = s ? flattenPaths(s.output) : [];
      return { step: n, stepNumber: i + 1, sampled: !!s, fields };
    });
  }, [upstream, samples]);

  const totalFields = groups.reduce((sum, g) => sum + g.fields.length, 0);

  // Flat filtered list across all steps
  const flatFiltered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out: {
      stepNumber: number;
      stepName: string;
      nodeId: string;
      path: string;
      value: unknown;
    }[] = [];
    for (const g of groups) {
      for (const f of g.fields) {
        if (
          !needle ||
          f.path.toLowerCase().includes(needle) ||
          (typeof f.value === 'string' ? f.value : JSON.stringify(f.value ?? ''))
            .toLowerCase()
            .includes(needle)
        ) {
          out.push({
            stepNumber: g.stepNumber,
            stepName: g.step.displayName,
            nodeId: g.step.id,
            path: f.path,
            value: f.value,
          });
        }
      }
    }
    return out;
  }, [groups, q]);

  const isSearching = q.trim().length > 0;

  return (
    <div
      className="flex w-[240px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl ring-1 ring-black/10"
      style={{ maxHeight: '55vh' }}
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search fields…"
          className="h-6 flex-1 bg-transparent text-xs placeholder:text-muted-foreground focus:outline-none"
        />
        {totalFields > 0 ? (
          <span className="ml-2 shrink-0 rounded-full bg-success/15 px-1.5 py-0.5 text-[9px] font-bold text-success">
            {String(totalFields)} fields
          </span>
        ) : null}
      </div>

      {/* Content */}
      <div className="min-h-0 overflow-y-auto">
        {upstream.length === 0 ? (
          <p className="px-3 py-5 text-center text-[11px] text-muted-foreground">
            No upstream steps yet.
          </p>
        ) : isSearching ? (
          /* Flat search results */
          flatFiltered.length === 0 ? (
            <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">No matches.</p>
          ) : (
            <div className="divide-y divide-border/40">
              {flatFiltered.map((f) => (
                <FieldRow
                  key={`${f.nodeId}.${f.path}`}
                  stepNumber={f.stepNumber}
                  path={f.path}
                  value={f.value}
                  token={formatToken(f.nodeId, f.path)}
                  onPick={onPick}
                  onClose={onClose}
                />
              ))}
            </div>
          )
        ) : (
          /* Grouped by step */
          groups.map((g) => (
            <StepGroup key={g.step.id} group={g} onPick={onPick} onClose={onClose} />
          ))
        )}
      </div>

      {/* Footer */}
      <div className="border-t border-border px-3 py-1.5 text-[9px] text-muted-foreground">
        Click any field to insert it. Use the focused input.
      </div>
    </div>
  );
}

// ─── Step group ───────────────────────────────────────────────────────────────

function StepGroup({
  group,
  onPick,
  onClose,
}: {
  group: {
    step: NodeDraft;
    stepNumber: number;
    sampled: boolean;
    fields: { path: string; value: unknown }[];
  };
  onPick: (token: string) => void;
  onClose: () => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const isTrigger = group.step.category === 'trigger';

  return (
    <div>
      {/* Step header */}
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/50"
      >
        <span
          className={cn(
            'grid h-4 w-4 shrink-0 place-items-center rounded text-[9px] font-bold',
            isTrigger ? 'bg-orange-100 text-orange-600' : 'bg-blue-100 text-blue-600',
          )}
        >
          {group.stepNumber}
        </span>
        <span className="flex-1 truncate text-[11px] font-semibold text-foreground">
          {group.step.displayName}
        </span>
        {group.sampled ? (
          <span className="shrink-0 text-[9px] text-success">{String(group.fields.length)}f</span>
        ) : (
          <span className="shrink-0 text-[9px] text-muted-foreground/50">not tested</span>
        )}
        <svg
          className={cn(
            'h-3 w-3 shrink-0 text-muted-foreground/40 transition-transform',
            collapsed && '-rotate-90',
          )}
          fill="none"
          viewBox="0 0 12 12"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path strokeLinecap="round" d="M2 4l4 4 4-4" />
        </svg>
      </button>

      {/* Fields */}
      {!collapsed ? (
        <div className="divide-y divide-border/30 border-t border-border/40">
          {!group.sampled ? (
            <p className="px-3 py-2 text-[10px] italic text-muted-foreground">
              Test step {group.stepNumber} to see its fields.
            </p>
          ) : group.fields.length === 0 ? (
            <p className="px-3 py-2 text-[10px] italic text-muted-foreground">No output.</p>
          ) : (
            group.fields.map((f) => (
              <FieldRow
                key={`${group.step.id}.${f.path}`}
                path={f.path}
                value={f.value}
                token={formatToken(group.step.id, f.path)}
                onPick={onPick}
                onClose={onClose}
              />
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

// ─── Field row ────────────────────────────────────────────────────────────────

function FieldRow({
  stepNumber,
  path,
  value,
  token,
  onPick,
  onClose,
}: {
  stepNumber?: number;
  path: string;
  value: unknown;
  token: string;
  onPick: (token: string) => void;
  onClose: () => void;
}) {
  const rawLeaf = path ? path.split('.').pop()! : 'output';
  // Show a friendly label (e.g. "Spreadsheet ID"); the inserted token stays exact.
  const leaf = path ? humanizeKey(rawLeaf) : 'Output';
  const preview = previewValue(value);

  return (
    <button
      type="button"
      title={path || 'output'}
      onClick={() => {
        onPick(token);
        onClose();
      }}
      className="group flex w-full items-baseline gap-2 px-3 py-1.5 text-left transition-colors hover:bg-accent"
    >
      {stepNumber ? (
        <span className="shrink-0 text-[9px] font-bold text-muted-foreground/50">{stepNumber}</span>
      ) : null}
      <span className="flex-1 min-w-0">
        <span className="block truncate text-[11px] font-medium text-foreground group-hover:text-primary">
          {leaf}
        </span>
        <span className="block truncate font-mono text-[9px] text-muted-foreground/60">
          {preview}
        </span>
      </span>
    </button>
  );
}
