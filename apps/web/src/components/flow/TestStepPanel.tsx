'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Button } from '../ui/Button';
import { flattenPaths, formatToken } from '../../lib/expression';
import type { NodeDraft, TestSample, TestStatus } from '../../lib/flow-types';

interface TestStepPanelProps {
  flowId: string;
  node: NodeDraft;
  upstreamOutputs: Record<string, unknown>;
  lastSample: TestSample | undefined;
  onTested: (status: TestStatus, sample?: TestSample) => void;
  onSaveSample: (output: unknown) => void;
}

interface TestRunResponse {
  outcome: 'succeeded' | 'failed';
  output?: unknown;
  errorCode?: string;
  errorMessage?: string;
  events: { type: string; payload: unknown }[];
  resolvedInput: unknown;
}

export function TestStepPanel({
  flowId,
  node,
  upstreamOutputs,
  lastSample,
  onTested,
  onSaveSample,
}: TestStepPanelProps): React.ReactElement {
  const [result, setResult] = useState<TestRunResponse | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const isTrigger = node.category === 'trigger';

  const runMut = useMutation({
    mutationFn: async () => {
      const flowNode = {
        id: node.id,
        packKey: node.packKey,
        packVersion: node.packVersion,
        unitKey: node.unitKey,
        ...(node.unitVersion !== undefined ? { unitVersion: node.unitVersion } : {}),
        ...(node.connectionId ? { connectionId: node.connectionId } : {}),
        inputs: node.inputs,
      };
      return api<TestRunResponse>(`/api/flows/${flowId}/nodes/${node.id}/test-run`, {
        method: 'POST',
        body: JSON.stringify({ node: flowNode, upstreamOutputs }),
      });
    },
    onSuccess: (data) => {
      setResult(data);
      const status: TestStatus = data.outcome === 'succeeded' ? 'success' : 'error';
      if (data.outcome === 'succeeded') {
        const sample: TestSample = {
          output: data.output,
          capturedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        onTested(status, sample);
        onSaveSample(data.output);
      } else {
        onTested(status);
      }
    },
    onError: (err) => {
      setResult({
        outcome: 'failed',
        errorCode: 'http.error',
        errorMessage: err instanceof Error ? err.message : 'Test run failed',
        events: [],
        resolvedInput: null,
      });
      onTested('error');
    },
  });

  const current =
    result ??
    (lastSample
      ? ({
          outcome: 'succeeded',
          output: lastSample.output,
          events: [],
          resolvedInput: null,
        } satisfies TestRunResponse)
      : null);

  function copyToken(path: string) {
    void navigator.clipboard.writeText(formatToken(node.id, path));
    setCopied(path);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <div className="space-y-4">
      {/* Info banner */}
      <div className="rounded-lg border border-primary/20 bg-accent px-3 py-2.5 text-xs text-accent-foreground">
        {isTrigger
          ? 'Fetch a recent event to confirm everything is working.'
          : 'Test this step with your configured inputs to see real output.'}
      </div>

      {/* Test / Re-test button row */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-semibold text-foreground">
            {isTrigger ? 'Fetch a sample event' : 'Test this step'}
          </p>
          <p className="text-xs text-muted-foreground">
            {isTrigger
              ? 'Pulls a recent real event so you can map its fields below.'
              : 'Runs with your configured inputs and shows the real output.'}
          </p>
        </div>
        <Button
          size="sm"
          variant="primary"
          loading={runMut.isPending}
          onClick={() => {
            runMut.mutate();
          }}
        >
          {lastSample ? 'Re-test' : isTrigger ? 'Fetch sample' : 'Test step'}
        </Button>
      </div>

      {/* No result yet */}
      {!current ? (
        <div className="rounded-md border border-dashed border-border bg-muted/50 px-4 py-8 text-center text-xs text-muted-foreground">
          {isTrigger
            ? 'Fetch a sample to see what data this trigger provides.'
            : 'Run a test to see the output and populate variables for downstream steps.'}
        </div>
      ) : current?.outcome === 'succeeded' ? (
        /* ── Success — Zapier-style sample output ── */
        <div className="overflow-hidden rounded-xl border border-success/30 bg-success/5">
          <div className="flex items-center justify-between border-b border-success/20 px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="inline-block h-2 w-2 rounded-full bg-success" />
              <span className="text-xs font-semibold text-success">
                {lastSample
                  ? `Sample saved · ${new Date(lastSample.updatedAt).toLocaleString()}`
                  : 'Success'}
              </span>
            </div>
            <span className="text-[10px] text-muted-foreground">
              Click any row to copy as a variable
            </span>
          </div>

          {/* Output rows — value is primary, path shown as tooltip */}
          <SampleRows nodeId={node.id} value={current.output} copied={copied} onCopy={copyToken} />
        </div>
      ) : (
        /* ── Failure ── */
        <div className="overflow-hidden rounded-xl border border-destructive/30 bg-destructive/5">
          <div className="flex items-center gap-2 border-b border-destructive/20 px-3 py-2">
            <span className="inline-block h-2 w-2 rounded-full bg-destructive" />
            <span className="text-xs font-semibold text-destructive">
              {current.errorCode ?? 'Failed'}
            </span>
          </div>
          <div className="p-3">
            <p className="text-xs text-destructive/80">
              {current.errorMessage ?? 'An error occurred.'}
            </p>
            {current.events.length > 0 ? (
              <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[10px] text-muted-foreground">
                {JSON.stringify(current.events, null, 2)}
              </pre>
            ) : null}
          </div>
        </div>
      )}

      {/* Continue to next step is in the drawer footer — always visible above the fold */}
    </div>
  );
}

// ─── Sample output rows ────────────────────────────────────────────────────────

function SampleRows({
  nodeId,
  value,
  copied,
  onCopy,
}: {
  nodeId: string;
  value: unknown;
  copied: string | null;
  onCopy: (path: string) => void;
}) {
  const paths = flattenPaths(value);
  if (paths.length === 0) {
    return <p className="px-3 py-4 text-center text-xs text-muted-foreground">No output data.</p>;
  }

  return (
    <div className="max-h-80 divide-y divide-border/40 overflow-y-auto bg-card">
      {paths.map(({ path, value: v }) => {
        const token = formatToken(nodeId, path);
        const isCopied = copied === path;
        const displayVal = previewVal(v);

        return (
          <div
            key={path || '$root'}
            className="group flex cursor-pointer items-center gap-3 px-3 py-2 transition-colors hover:bg-accent"
            onClick={() => {
              onCopy(path);
            }}
            title={`Click to copy: ${token}`}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onCopy(path);
            }}
          >
            {/* Value — primary content */}
            <span className="flex-1 truncate font-mono text-[11px] text-foreground">
              {displayVal}
            </span>

            {/* Path — secondary, appears on hover */}
            <span className="hidden shrink-0 max-w-[140px] truncate font-mono text-[10px] text-muted-foreground/60 group-hover:inline">
              {path || '(root)'}
            </span>

            {/* Copy state */}
            {isCopied ? (
              <span className="shrink-0 text-[10px] font-semibold text-success">✓ Copied</span>
            ) : (
              <span className="shrink-0 text-[10px] text-muted-foreground/0 transition-colors group-hover:text-primary">
                copy
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function previewVal(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return '—';
  if (typeof v === 'string') return v.length > 80 ? `${v.slice(0, 80)}…` : `"${v}"`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${String(v.length)} items]`;
  return '{…}';
}
