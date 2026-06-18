'use client';

import { useState } from 'react';
import { CheckCircle2, XCircle, ChevronRight, X, Clock, Activity } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { InlineRunResponse, RunStepResult, StepStatus } from '../../lib/flow-types';

interface RunResultsPanelProps {
  result: InlineRunResponse;
  /** nodeId -> human label for steps (top-level + nested branch nodes). */
  labels: Record<string, { displayName: string; unitKey: string }>;
  onClose: () => void;
  onSelectNode?: (nodeId: string) => void;
}

/**
 * Bottom "run console" — shows the folded projection of a whole-flow inline
 * test run: overall status + per-step input → output → duration → error.
 */
export function RunResultsPanel({ result, labels, onClose, onSelectNode }: RunResultsPanelProps) {
  const { run, steps } = result;
  const ok = run.status === 'succeeded';

  return (
    <section className="flex h-72 shrink-0 flex-col border-t border-border bg-card">
      {/* Summary bar */}
      <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-2.5">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset',
              ok
                ? 'bg-success/10 text-success ring-success/20'
                : 'bg-destructive/10 text-destructive ring-destructive/20',
            )}
          >
            {ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
            {ok ? 'Run succeeded' : 'Run failed'}
          </span>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Activity className="size-3.5" />
            {steps.length} step{steps.length === 1 ? '' : 's'}
          </span>
          {run.durationMs !== null ? (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Clock className="size-3.5" />
              {formatMs(run.durationMs)}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close run results"
          className="grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </header>

      {/* Failure banner */}
      {!ok && run.errorMessage ? (
        <div className="border-b border-destructive/20 bg-destructive/5 px-5 py-2 text-xs text-destructive">
          <span className="font-mono font-semibold">{run.errorCode}</span> — {run.errorMessage}
        </div>
      ) : null}

      {/* Step list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {steps.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            No steps executed. The trigger fired but no downstream step ran.
          </p>
        ) : (
          <ol className="space-y-1">
            {steps.map((step, i) => (
              <StepRow
                key={`${step.nodeId}:${String(step.attempt)}`}
                index={i + 1}
                step={step}
                label={labels[step.nodeId]}
                onSelectNode={onSelectNode}
              />
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

function StepRow({
  index,
  step,
  label,
  onSelectNode,
}: {
  index: number;
  step: RunStepResult;
  label?: { displayName: string; unitKey: string };
  onSelectNode?: (nodeId: string) => void;
}) {
  const [open, setOpen] = useState(step.status === 'failed');
  const failed = step.status === 'failed';

  return (
    <li className="overflow-hidden rounded-lg border border-border">
      <button
        type="button"
        onClick={() => {
          setOpen((o) => !o);
        }}
        className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-secondary/60"
      >
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-90',
          )}
        />
        <StatusDot status={step.status} />
        <span className="grid size-5 shrink-0 place-items-center rounded bg-muted text-[10px] font-semibold text-muted-foreground">
          {index}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {label?.displayName ?? step.nodeId}
        </span>
        <span className="hidden truncate font-mono text-[10px] text-muted-foreground sm:inline">
          {label?.unitKey ?? step.unitKey}
        </span>
        {step.durationMs !== null ? (
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
            {formatMs(step.durationMs)}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="space-y-2 border-t border-border bg-muted/30 px-3 py-2.5">
          {failed ? (
            <div className="rounded-md border border-destructive/20 bg-destructive/5 px-2.5 py-2 text-[11px] text-destructive">
              <span className="font-mono font-semibold">{step.errorCode}</span>
              {step.errorMessage ? <> — {step.errorMessage}</> : null}
            </div>
          ) : null}
          <JsonBlock title="Input" value={step.input} />
          {!failed ? <JsonBlock title="Output" value={step.output} /> : null}
          {onSelectNode ? (
            <button
              type="button"
              onClick={() => {
                onSelectNode(step.nodeId);
              }}
              className="text-[11px] font-medium text-primary hover:underline"
            >
              Open step →
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function StatusDot({ status }: { status: StepStatus }) {
  const cls =
    status === 'succeeded'
      ? 'bg-success'
      : status === 'failed'
        ? 'bg-destructive'
        : status === 'running'
          ? 'bg-primary animate-pulse'
          : 'bg-muted-foreground/40';
  return <span className={cn('size-2 shrink-0 rounded-full', cls)} aria-hidden />;
}

function JsonBlock({ title, value }: { title: string; value: unknown }) {
  const text = formatJson(value);
  return (
    <div>
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </div>
      <pre className="max-h-40 overflow-auto rounded-md border border-border bg-card px-2.5 py-2 font-mono text-[11px] leading-relaxed text-foreground">
        {text}
      </pre>
    </div>
  );
}

function formatJson(value: unknown): string {
  if (value === undefined) return '—';
  try {
    return JSON.stringify(value, null, 2) ?? '—';
  } catch {
    return '[unserializable value]';
  }
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${String(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}
