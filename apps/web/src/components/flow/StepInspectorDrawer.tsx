'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Repeat } from 'lucide-react';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { Drawer } from '../ui/Drawer';
import type {
  JsonSchemaNode,
  NodeDraft,
  TestSample,
  TestStatus,
  UnitDetail,
  UnitMeta,
  UnitsCatalog,
} from '../../lib/flow-types';
import { SchemaForm } from './SchemaForm';
import { TestStepPanel } from './TestStepPanel';
import { ConnectionPicker } from './ConnectionPicker';
import { BranchConditionEditor } from './BranchConditionEditor';

interface StepInspectorDrawerProps {
  open: boolean;
  flowId: string;
  projectId: string;
  env: 'test' | 'live';
  node: NodeDraft;
  upstream: NodeDraft[];
  samples: Record<string, TestSample>;
  status: TestStatus;
  onClose: () => void;
  onChange: (next: NodeDraft) => void;
  onTested: (status: TestStatus, sample?: TestSample) => void;
  onSaveSample: (output: unknown) => void;
  onRemove: () => void;
  onChangeUnit: (meta: UnitMeta) => void;
  onChangeApp: () => void;
  /** Called when the user wants to configure the next step after testing this one. */
  onContinueToNext?: () => void;
}

type Tab = 'setup' | 'configure' | 'test';

/**
 * Right-side step editor — Zapier-style: Setup → Configure → Test.
 *
 *   Setup     → App + Event/Action + Account (connection)
 *   Configure → Field inputs (SchemaForm)
 *   Test      → Run test, view sample output
 */
export function StepInspectorDrawer({
  open,
  flowId,
  projectId,
  env,
  node,
  upstream,
  samples,
  status,
  onClose,
  onChange,
  onTested,
  onSaveSample,
  onRemove,
  onChangeUnit,
  onChangeApp,
  onContinueToNext,
}: StepInspectorDrawerProps) {
  const [tab, setTab] = useState<Tab>('setup');
  const [testSucceeded, setTestSucceeded] = useState(false);

  const isTrigger = node.category === 'trigger';

  // Reset to setup when a different node is opened.
  // If there's already a saved sample for this node, mark as succeeded.
  useEffect(() => {
    setTab('setup');
    setTestSucceeded(Boolean(samples[node.id]));
  }, [node.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const catalogQuery = useQuery({
    queryKey: ['units'],
    queryFn: () => api<UnitsCatalog>('/api/units'),
    staleTime: 5 * 60_000,
    enabled: open && !node.branches,
  });

  const siblings = useMemo<UnitMeta[]>(
    () =>
      (catalogQuery.data?.units ?? []).filter(
        (u) =>
          u.packKey === node.packKey &&
          u.packVersion === node.packVersion &&
          (isTrigger ? u.category === 'trigger' : u.category !== 'trigger'),
      ),
    [catalogQuery.data, node.packKey, node.packVersion, isTrigger],
  );

  const isRouter = Boolean(node.branches);

  const detailQuery = useQuery({
    queryKey: ['unit-detail', node.packKey, node.packVersion, node.unitKey, node.unitVersion],
    queryFn: () => {
      const qs = node.unitVersion ? `?version=${String(node.unitVersion)}` : '';
      return api<UnitDetail>(
        `/api/units/${encodeURIComponent(node.packKey)}/${encodeURIComponent(node.packVersion)}/${encodeURIComponent(node.unitKey)}${qs}`,
      );
    },
    // Never fetch for router nodes — they're synthetic and have no API record.
    enabled: open && !isRouter,
    staleTime: 5 * 60_000,
  });

  const upstreamOutputs = useMemo(() => {
    const out: Record<string, unknown> = {};
    for (const n of upstream) {
      const s = samples[n.id];
      if (s) out[n.id] = s.output;
    }
    return out;
  }, [upstream, samples]);

  const detail = detailQuery.data;

  // Completion signals for the progress tabs.
  const setupDone = !detail?.auth?.required || !!node.connectionId;
  const hasInputFields = Object.keys(detail?.inputSchema?.properties ?? {}).length > 0;
  const configureDone = !hasInputFields || Object.keys(node.inputs).length > 0;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          {detail?.iconUrl ? (
            <img src={detail.iconUrl} alt="" className="size-5 shrink-0 rounded object-contain" />
          ) : null}
          <span
            className={cn(
              'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
              status === 'success'
                ? 'bg-success'
                : status === 'error'
                  ? 'bg-destructive'
                  : 'bg-muted-foreground/40',
            )}
            aria-hidden
          />
          <input
            type="text"
            value={node.displayName}
            onChange={(e) => onChange({ ...node, displayName: e.target.value })}
            className="-ml-1 w-full min-w-0 rounded border-0 bg-transparent p-0 px-1 text-sm font-semibold text-foreground outline-none hover:bg-secondary focus:bg-secondary focus:ring-0"
          />
        </span>
      }
      subtitle={isRouter ? 'Conditional branches' : `${node.packDisplayName} · ${isTrigger ? 'Trigger' : 'Action'}`}
      footer={
        tab === 'test' && testSucceeded && onContinueToNext ? (
          /* Test succeeded — primary action is Continue, delete stays as ghost */
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onRemove}
              className="shrink-0 text-xs font-medium text-muted-foreground transition-colors hover:text-destructive"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={onContinueToNext}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Continue to next step
              <svg className="h-4 w-4" fill="none" viewBox="0 0 16 16" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 8h10M9 4l4 4-4 4" />
              </svg>
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={onRemove}
              className="text-xs font-medium text-destructive transition-colors hover:text-destructive/80"
            >
              Delete step
            </button>
            <span className="text-[11px] text-muted-foreground">
              {isRouter ? 'Router' : detail ? `v${String(detail.unitVersion)} · ${detail.category}` : ''}
            </span>
          </div>
        )
      }
    >
      {/* ── ROUTER: dedicated branch condition editor, no tabs ─────── */}
      {isRouter && node.branches ? (
        <div className="px-5 py-5">
          <div className="mb-4">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Configure branches
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Each path runs when its conditions match. The first matching path
              runs (or all, depending on mode). An empty-condition path is the
              fallback — it always runs if no other path matched.
            </p>
          </div>
          <BranchConditionEditor
            branches={node.branches}
            onChange={(next) => onChange({ ...node, branches: next })}
            upstream={upstream}
            samples={samples}
          />
        </div>
      ) : null}

      {/* Progress tabs — triggers and actions only (not router) */}
      {!isRouter ? (
        <>
        <ProgressTabs
          tab={tab}
          setTab={setTab}
          setupDone={setupDone}
          configureDone={configureDone}
        />

      <div className="px-5 py-5">
        {/* ── SETUP: App · Event · Account ─────────────────────────── */}
        {tab === 'setup' ? (
          detailQuery.isPending ? (
            <p className="text-xs text-muted-foreground">Loading…</p>
          ) : detailQuery.isError ? (
            <p className="text-xs text-destructive">Failed to load step details.</p>
          ) : (
            <div className="space-y-5">
              {/* App */}
              <div>
                <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  App
                </p>
                <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    {detailQuery.data!.iconUrl ? (
                      <img src={detailQuery.data!.iconUrl} alt="" className="size-6 shrink-0 rounded object-contain" />
                    ) : null}
                    <span className="text-sm font-medium">{node.packDisplayName}</span>
                  </div>
                  <button
                    type="button"
                    onClick={onChangeApp}
                    className="flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  >
                    <Repeat className="size-3" />
                    Change
                  </button>
                </div>
              </div>

              {/* Event / Action */}
              <div>
                <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {detailQuery.data!.setupEventLabel ?? (isTrigger ? 'Trigger event' : 'Action')}
                </label>
                {node.branches ? (
                  <p className="text-sm font-medium">{node.displayName}</p>
                ) : (
                  <select
                    value={node.unitKey}
                    onChange={(e) => {
                      const next = siblings.find((u) => u.unitKey === e.target.value);
                      if (next && next.unitKey !== node.unitKey) onChangeUnit(next);
                    }}
                    disabled={siblings.length <= 1}
                    className="block h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-foreground shadow-soft transition-colors focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-60"
                  >
                    {siblings.some((u) => u.unitKey === node.unitKey) ? null : (
                      <option value={node.unitKey}>{node.displayName}</option>
                    )}
                    {siblings.map((u) => (
                      <option key={u.unitKey} value={u.unitKey}>
                        {u.displayName}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Account */}
              {detailQuery.data!.auth ? (
                <div>
                  <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Account
                  </p>
                  <ConnectionPicker
                    packKey={node.packKey}
                    packDisplayName={node.packDisplayName}
                    projectId={projectId}
                    env={env}
                    required={detailQuery.data!.auth.required}
                    value={node.connectionId}
                    onChange={(connectionId) => onChange({ ...node, connectionId })}
                  />
                </div>
              ) : null}

              <div className="flex justify-end">
                <ContinueButton
                  disabled={detailQuery.data!.auth?.required && !node.connectionId}
                  onClick={() => setTab('configure')}
                />
              </div>
            </div>
          )
        ) : null}

        {/* ── CONFIGURE: Input fields ───────────────────────────────── */}
        {tab === 'configure' ? (
          detailQuery.isPending ? (
            <p className="text-xs text-muted-foreground">Loading…</p>
          ) : detailQuery.isError ? (
            <p className="text-xs text-destructive">Failed to load schema.</p>
          ) : (
            <div className="space-y-4">
              {detailQuery.data!.auth?.required && !node.connectionId ? (
                <div className="rounded-lg border border-dashed border-border bg-muted/40 px-3 py-4 text-center text-xs text-muted-foreground">
                  Connect an account in the <strong>Setup</strong> tab first.
                </div>
              ) : hasInputFields ? (
                <SchemaForm
                  schema={detailQuery.data!.inputSchema}
                  value={node.inputs}
                  onChange={(next) => onChange({ ...node, inputs: next })}
                  upstream={upstream}
                  samples={samples}
                  unitRef={{
                    packKey: node.packKey,
                    packVersion: node.packVersion,
                    unitKey: node.unitKey,
                    connectionId: node.connectionId,
                  }}
                />
              ) : (
                <div className="rounded-lg border border-dashed border-border bg-muted/40 px-3 py-4 text-center text-xs text-muted-foreground">
                  No additional configuration needed for this step.
                </div>
              )}

              {node.branches ? (
                <div className="border-t border-border pt-4">
                  <h4 className="mb-2 text-xs font-semibold text-foreground">Branch Conditions</h4>
                  <BranchConditionEditor
                    branches={node.branches}
                    onChange={(next) => onChange({ ...node, branches: next })}
                    upstream={upstream}
                    samples={samples}
                  />
                </div>
              ) : null}

              <div className="flex justify-end">
                <ContinueButton onClick={() => setTab('test')} />
              </div>
            </div>
          )
        ) : null}

        {/* ── TEST: Run & view output ───────────────────────────────── */}
        {tab === 'test' ? (
          <div className="space-y-4">
            {isTrigger ? (
              <TriggerTestInfo
                outputSchema={detail?.outputSchema ?? { type: 'object', properties: {} }}
                hasConnection={detail?.auth ? !!node.connectionId : undefined}
              />
            ) : null}
            <TestStepPanel
              flowId={flowId}
              node={node}
              upstreamOutputs={upstreamOutputs}
              lastSample={samples[node.id]}
              onTested={(status, sample) => {
                setTestSucceeded(status === 'success');
                if (status === 'success') setTab('test'); // stay on test tab
                onTested(status, sample);
              }}
              onSaveSample={onSaveSample}
            />
          </div>
        ) : null}
      </div>
      </>
      ) : null}
    </Drawer>
  );
}

// ─── Shared sub-components ────────────────────────────────────────────────────

function ProgressTabs({
  tab,
  setTab,
  setupDone,
  configureDone,
}: {
  tab: Tab;
  setTab: (t: Tab) => void;
  setupDone: boolean;
  configureDone: boolean;
}) {
  const steps: { key: Tab; label: string; done: boolean }[] = [
    { key: 'setup', label: 'Setup', done: setupDone },
    { key: 'configure', label: 'Configure', done: configureDone },
    { key: 'test', label: 'Test', done: false },
  ];

  return (
    <nav className="sticky top-0 z-10 flex items-center gap-0.5 border-b border-border bg-card px-3 py-2">
      {steps.map((step, i) => (
        <div key={step.key} className="flex items-center">
          <button
            type="button"
            onClick={() => setTab(step.key)}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
              tab === step.key ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span
              className={cn(
                'grid size-[18px] shrink-0 place-items-center rounded-full text-[10px] font-bold leading-none',
                tab === step.key
                  ? 'bg-primary text-primary-foreground'
                  : step.done
                    ? 'bg-success/15 text-success'
                    : 'bg-muted text-muted-foreground',
              )}
            >
              {step.done && tab !== step.key ? '✓' : String(i + 1)}
            </span>
            <span
              className={cn(
                tab === step.key ? 'text-foreground' : step.done ? 'text-success' : 'text-muted-foreground',
              )}
            >
              {step.label}
            </span>
          </button>
          {i < steps.length - 1 ? (
            <span className="mx-0.5 text-[10px] text-muted-foreground/40">›</span>
          ) : null}
        </div>
      ))}
    </nav>
  );
}

function ContinueButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="rounded-lg bg-primary px-5 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-40"
    >
      Continue
    </button>
  );
}

function TriggerTestInfo({
  outputSchema,
  hasConnection,
}: {
  outputSchema: JsonSchemaNode;
  hasConnection?: boolean;
}) {
  const fields = outputSchema.properties ? Object.entries(outputSchema.properties) : [];
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-primary/15 bg-accent px-3 py-2.5">
        <p className="text-xs font-medium text-accent-foreground">
          {hasConnection === false
            ? '⚠️ Connect your account in Setup to activate this trigger.'
            : 'Fetch a recent event to confirm everything is working.'}
        </p>
      </div>
      {fields.length > 0 ? (
        <div>
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            Output fields
          </p>
          <div className="space-y-1">
            {fields.map(([key, schema]) => (
              <div
                key={key}
                className="flex items-center gap-2 rounded-md border border-border bg-muted/50 px-2.5 py-1.5"
              >
                <code className="text-[11px] font-medium text-primary">{key}</code>
                <span className="text-[10px] text-muted-foreground">{schema.type ?? 'any'}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
