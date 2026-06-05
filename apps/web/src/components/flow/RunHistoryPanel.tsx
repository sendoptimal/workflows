'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  XCircle,
  Clock,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  AlertCircle,
} from 'lucide-react';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';

interface RunStep {
  id: string;
  nodeId: string;
  packKey: string;
  unitKey: string;
  status: string;
  attempt: number;
  durationMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  input: unknown;
  output: unknown;
}

interface RunLog {
  runId: string;
  nodeId: string | null;
  level: string;
  message: string;
  emittedAt: string;
}

interface RunEntry {
  id: string;
  env: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  createdAt: string;
  steps: RunStep[];
  logs: RunLog[];
}

interface RunHistoryResponse {
  runs: RunEntry[];
  nextCursor: string | null;
}

interface RunHistoryPanelProps {
  flowId: string;
}

export function RunHistoryPanel({ flowId }: RunHistoryPanelProps) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['flow-runs', flowId],
    queryFn: () => api<RunHistoryResponse>(`/api/flows/${flowId}/runs?limit=20`),
    refetchInterval: 10_000,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
        Loading run history…
      </div>
    );
  }

  if (error) {
    return (
      <div className="px-4 py-4 text-xs text-destructive">
        Failed to load runs: {error.message}
      </div>
    );
  }

  const runs = data?.runs ?? [];

  if (runs.length === 0) {
    return (
      <div className="px-4 py-6 text-center text-xs text-muted-foreground">
        No runs yet. Publish and trigger your flow, or click "Test run" to execute.
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Run History
        </h3>
        <button
          type="button"
          onClick={() => void refetch()}
          className="text-[10px] text-muted-foreground hover:text-foreground"
        >
          Refresh
        </button>
      </div>
      <div className="max-h-105 overflow-y-auto">
        {runs.map((run) => (
          <RunRow key={run.id} run={run} />
        ))}
      </div>
    </div>
  );
}

function RunRow({ run }: { run: RunEntry }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="border-b border-border last:border-b-0">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-accent/50"
      >
        {expanded ? (
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
        )}
        <StatusIcon status={run.status} />
        <span className="flex-1 truncate text-xs font-medium text-foreground">
          {run.id.slice(0, 8)}
        </span>
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[10px] font-medium uppercase',
            run.env === 'live'
              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
              : 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
          )}
        >
          {run.env}
        </span>
        {run.durationMs != null && (
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <Clock className="size-2.5" />
            {formatDuration(run.durationMs)}
          </span>
        )}
        <span className="text-[10px] text-muted-foreground">
          {formatTime(run.createdAt)}
        </span>
      </button>

      {expanded && (
        <div className="border-t border-border/50 bg-muted/30 px-4 py-2">
          {/* Steps */}
          {run.steps.length > 0 && (
            <div className="space-y-1">
              {run.steps.map((step, i) => (
                <StepRow key={step.id ?? i} step={step} />
              ))}
            </div>
          )}

          {/* Logs */}
          {run.logs.length > 0 && (
            <div className="mt-2 space-y-1">
              <div className="text-[10px] font-semibold uppercase text-muted-foreground">Logs</div>
              {run.logs.map((log, i) => (
                <LogRow key={i} log={log} />
              ))}
            </div>
          )}

          {run.steps.length === 0 && run.logs.length === 0 && (
            <p className="text-[10px] text-muted-foreground">No step data recorded for this run.</p>
          )}
        </div>
      )}
    </div>
  );
}

function StepRow({ step }: { step: RunStep }) {
  const [showDetail, setShowDetail] = useState(false);

  return (
    <div>
      <button
        type="button"
        onClick={() => setShowDetail(!showDetail)}
        className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-accent/50"
      >
        <StatusIcon status={step.status} size="sm" />
        <span className="flex-1 truncate text-[11px] text-foreground">
          {step.packKey}/{step.unitKey}
        </span>
        {step.durationMs != null && (
          <span className="text-[10px] text-muted-foreground">{formatDuration(step.durationMs)}</span>
        )}
        {step.errorCode && (
          <span className="max-w-35 truncate text-[10px] text-destructive">
            {step.errorCode}
          </span>
        )}
      </button>

      {showDetail && (
        <div className="ml-6 mt-1 space-y-1.5 rounded border border-border/50 bg-card p-2">
          {step.errorMessage && (
            <ErrorBlock label="Error" value={step.errorMessage} />
          )}
          {step.input != null && (
            <JsonBlock label="Input" value={step.input} />
          )}
          {step.output != null && (
            <JsonBlock label="Output" value={step.output} />
          )}
        </div>
      )}
    </div>
  );
}

function LogRow({ log }: { log: RunLog }) {
  return (
    <div className="flex items-start gap-2 rounded px-2 py-1 text-[10px]">
      <AlertCircle
        className={cn(
          'mt-0.5 size-3 shrink-0',
          log.level === 'error' ? 'text-destructive' : 'text-warning',
        )}
      />
      <span className="min-w-0 flex-1 wrap-break-word text-foreground">{log.message}</span>
      <CopyButton text={log.message} />
    </div>
  );
}

function ErrorBlock({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold text-destructive">{label}</span>
        <CopyButton text={value} />
      </div>
      <p className="mt-0.5 wrap-break-word text-[10px] leading-relaxed text-destructive/80">
        {value}
      </p>
    </div>
  );
}

function JsonBlock({ label, value }: { label: string; value: unknown }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold text-muted-foreground">{label}</span>
        <CopyButton text={text} />
      </div>
      <pre className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap wrap-break-word rounded bg-muted/50 p-1.5 font-mono text-[10px] leading-relaxed text-foreground">
        {text}
      </pre>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label="Copy"
      className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </button>
  );
}

function StatusIcon({ status, size = 'md' }: { status: string; size?: 'sm' | 'md' }) {
  const s = size === 'sm' ? 'size-3' : 'size-3.5';
  switch (status) {
    case 'succeeded':
      return <CheckCircle2 className={cn(s, 'text-emerald-500')} />;
    case 'failed':
      return <XCircle className={cn(s, 'text-destructive')} />;
    case 'running':
      return <Clock className={cn(s, 'animate-spin text-blue-500')} />;
    default:
      return <Clock className={cn(s, 'text-muted-foreground')} />;
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
