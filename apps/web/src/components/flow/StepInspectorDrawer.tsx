'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Info, Repeat } from 'lucide-react';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { humanizeKey } from '../../lib/humanize';
import { Drawer } from '../ui/Drawer';
import type {
  JsonSchemaNode,
  NodeDraft,
  RetryPolicyDraft,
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
import { CronEditor } from './CronEditor';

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
  /** Builds the current flow graph — used to provision a catch-hook webhook URL. */
  buildGraph?: () => unknown;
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
  buildGraph,
}: StepInspectorDrawerProps) {
  const [tab, setTab] = useState<Tab>('setup');
  const [testSucceeded, setTestSucceeded] = useState(false);

  const isTrigger = node.category === 'trigger';

  // Identity of the *unit* mounted in this node. A node keeps its `id` when its
  // app/event is swapped in place (Stripe → HTTP), so anything that seeds local
  // state from props at mount — or that should reset on a swap — must key off
  // this, not `node.id`. Used as the remount key for every stateful child below.
  const unitIdentity = `${node.id}:${node.packKey}:${node.packVersion}:${node.unitKey}:${node.unitVersion ?? ''}`;

  // Reset to setup when a different node is opened OR the unit is swapped.
  // After a swap the old sample is purged upstream, so this reads false.
  useEffect(() => {
    setTab('setup');
    setTestSucceeded(Boolean(samples[node.id]));
  }, [unitIdentity]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // Stable identity so SchemaForm's UnitRefContext value doesn't change on every
  // keystroke (only when the unit/connection actually changes).
  const unitRef = useMemo(
    () => ({
      packKey: node.packKey,
      packVersion: node.packVersion,
      unitKey: node.unitKey,
      connectionId: node.connectionId,
    }),
    [node.packKey, node.packVersion, node.unitKey, node.connectionId],
  );

  // Completion signals for the progress tabs.
  const isSchedule = isTrigger && detail?.triggerType === 'schedule';
  const cronValue = node.inputs.cronExpression;
  const hasCron = typeof cronValue === 'string' && cronValue.trim().length > 0;
  const setupDone = !detail?.auth?.required || !!node.connectionId;
  const hasInputFields = Object.keys(detail?.inputSchema?.properties ?? {}).length > 0;
  const configureDone = isSchedule
    ? hasCron
    : !hasInputFields || Object.keys(node.inputs).length > 0;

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
      subtitle={
        isRouter
          ? 'Conditional branches'
          : `${node.packDisplayName} · ${isTrigger ? 'Trigger' : 'Action'}`
      }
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
              <svg
                className="h-4 w-4"
                fill="none"
                viewBox="0 0 16 16"
                stroke="currentColor"
                strokeWidth={2}
              >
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
              {isRouter
                ? 'Router'
                : detail
                  ? `v${String(detail.unitVersion)} · ${detail.category}`
                  : ''}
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
              Each path runs when its conditions match. The first matching path runs (or all,
              depending on mode). An empty-condition path is the fallback — it always runs if no
              other path matched.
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
                        {detailQuery.data.iconUrl ? (
                          <img
                            src={detailQuery.data.iconUrl}
                            alt=""
                            className="size-6 shrink-0 rounded object-contain"
                          />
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
                      {detailQuery.data.setupEventLabel ?? (isTrigger ? 'Trigger event' : 'Action')}
                    </label>
                    {node.branches ? (
                      <p className="text-sm font-medium">{node.displayName}</p>
                    ) : (
                      <EventSelect
                        units={siblings}
                        value={node.unitKey}
                        currentLabel={node.displayName}
                        currentDescription={node.description}
                        onSelect={onChangeUnit}
                      />
                    )}
                  </div>

                  {/* Account */}
                  {detailQuery.data.auth ? (
                    <div>
                      <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Account
                      </p>
                      <ConnectionPicker
                        key={unitIdentity}
                        packKey={node.packKey}
                        packDisplayName={node.packDisplayName}
                        projectId={projectId}
                        env={env}
                        required={detailQuery.data.auth.required}
                        value={node.connectionId}
                        onChange={(connectionId) => onChange({ ...node, connectionId })}
                      />
                    </div>
                  ) : null}

                  {isTrigger ? (
                    <WebhookUrlBlock
                      flowId={flowId}
                      env={env}
                      unitId={unitIdentity}
                      buildGraph={buildGraph}
                    />
                  ) : null}

                  <div className="flex justify-end">
                    <ContinueButton
                      disabled={detailQuery.data.auth?.required && !node.connectionId}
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
                  {/* Plain-language "what this step does", so a non-technical user
                  understands the purpose before filling anything in. */}
                  {detailQuery.data.description ? (
                    <div className="flex gap-2 rounded-lg border border-primary/15 bg-accent px-3 py-2.5">
                      <Info className="mt-px size-3.5 shrink-0 text-primary/70" aria-hidden />
                      <p className="text-[11px] leading-relaxed text-accent-foreground">
                        {detailQuery.data.description}
                      </p>
                    </div>
                  ) : null}

                  {detailQuery.data.auth?.required && !node.connectionId ? (
                    <div className="rounded-lg border border-dashed border-border bg-muted/40 px-3 py-4 text-center text-xs text-muted-foreground">
                      Connect an account in the <strong>Setup</strong> tab first.
                    </div>
                  ) : isSchedule ? (
                    <CronEditor
                      key={unitIdentity}
                      value={node.inputs}
                      onChange={(inputs) => onChange({ ...node, inputs })}
                    />
                  ) : hasInputFields ? (
                    <SchemaForm
                      key={unitIdentity}
                      schema={detailQuery.data.inputSchema}
                      value={node.inputs}
                      onChange={(next) => onChange({ ...node, inputs: next })}
                      upstream={upstream}
                      samples={samples}
                      unitRef={unitRef}
                    />
                  ) : (
                    <div className="rounded-lg border border-dashed border-border bg-muted/40 px-3 py-4 text-center text-xs text-muted-foreground">
                      No additional configuration needed for this step.
                    </div>
                  )}

                  {node.branches ? (
                    <div className="border-t border-border pt-4">
                      <h4 className="mb-2 text-xs font-semibold text-foreground">
                        Branch Conditions
                      </h4>
                      <BranchConditionEditor
                        branches={node.branches}
                        onChange={(next) => onChange({ ...node, branches: next })}
                        upstream={upstream}
                        samples={samples}
                      />
                    </div>
                  ) : null}

                  {/* Generic per-step retry override — applies to any unit. The unit
                  declares its own default; this lets a flow author override it. */}
                  <RetrySettings
                    value={node.retry}
                    unitDefault={detail?.retry ?? null}
                    onChange={(retry) => onChange({ ...node, retry })}
                  />

                  {!isTrigger ? (
                    <ErrorHandling
                      value={node.onError ?? 'halt'}
                      onChange={(onError) =>
                        onChange({ ...node, onError: onError === 'halt' ? undefined : onError })
                      }
                    />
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
                  key={unitIdentity}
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

/**
 * Event / action picker. Replaces a bare native <select> with a popover that
 * shows each option's description, so the user understands what an event does
 * before choosing it. Collapses to a static label when there's only one option.
 */
function EventSelect({
  units,
  value,
  currentLabel,
  currentDescription,
  onSelect,
}: {
  units: UnitMeta[];
  value: string;
  currentLabel: string;
  currentDescription?: string;
  onSelect: (u: UnitMeta) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const current = units.find((u) => u.unitKey === value);
  const label = current?.displayName ?? currentLabel;
  const description = current?.description ?? currentDescription;
  const disabled = units.length <= 1;

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Single option — no need for a dropdown, just show what it is.
  if (disabled) {
    return (
      <div className="rounded-lg border border-input bg-muted/40 px-3 py-2">
        <p className="text-sm font-medium text-foreground">{label}</p>
        {description ? (
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((o) => !o);
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cn(
          'flex w-full items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-left shadow-soft transition-colors',
          'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30',
          open ? 'border-ring ring-[3px] ring-ring/30' : 'border-input hover:bg-secondary/50',
        )}
      >
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-foreground">{label}</span>
          {description ? (
            <span className="mt-0.5 line-clamp-1 block text-xs text-muted-foreground">
              {description}
            </span>
          ) : null}
        </span>
        <ChevronDown
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-180',
          )}
          aria-hidden
        />
      </button>

      {open ? (
        <div
          role="listbox"
          className="absolute inset-x-0 top-full z-20 mt-1.5 max-h-72 overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-float animate-in fade-in-0 zoom-in-95 duration-100"
        >
          {units.map((u) => {
            const active = u.unitKey === value;
            return (
              <button
                key={u.unitKey}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  if (u.unitKey !== value) onSelect(u);
                  setOpen(false);
                }}
                className={cn(
                  'flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors',
                  active ? 'bg-secondary' : 'hover:bg-muted/60',
                )}
              >
                <Check
                  className={cn(
                    'mt-0.5 size-4 shrink-0',
                    active ? 'text-primary' : 'text-transparent',
                  )}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-foreground">{u.displayName}</span>
                  {u.description ? (
                    <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                      {u.description}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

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
                tab === step.key
                  ? 'text-foreground'
                  : step.done
                    ? 'text-success'
                    : 'text-muted-foreground',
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

/**
 * Per-step retry override. Generic across every unit — the engine applies
 * `node.retry` over the unit's declared default over a platform default of 1.
 * Collapsed by default; shows the unit's own default as the baseline.
 */
function RetrySettings({
  value,
  unitDefault,
  onChange,
}: {
  value?: RetryPolicyDraft;
  unitDefault: RetryPolicyDraft | null;
  onChange: (next: RetryPolicyDraft | undefined) => void;
}) {
  const overridden = value !== undefined;
  const effective = value ?? unitDefault ?? { maxAttempts: 1, backoffMs: 0 };
  const defaultLabel = unitDefault
    ? `Retries ${String(unitDefault.maxAttempts)}× by default`
    : 'No automatic retry by default';

  return (
    <div className="border-t border-border pt-4">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-xs font-semibold text-foreground">Retries</h4>
          <p className="text-[11px] text-muted-foreground">{defaultLabel}</p>
        </div>
        <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <input
            type="checkbox"
            checked={overridden}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? {
                      maxAttempts: unitDefault?.maxAttempts ?? 3,
                      backoffMs: unitDefault?.backoffMs ?? 500,
                    }
                  : undefined,
              )
            }
            className="h-3.5 w-3.5 rounded border-muted-foreground/30"
          />
          Override
        </label>
      </div>

      {overridden ? (
        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-[11px] text-muted-foreground">Max attempts</span>
            <input
              type="number"
              min={1}
              max={10}
              value={effective.maxAttempts}
              onChange={(e) => {
                const n = Math.max(1, Math.min(10, Number.parseInt(e.target.value, 10) || 1));
                onChange({ ...effective, maxAttempts: n });
              }}
              className="mt-0.5 block w-full rounded-md border border-border bg-card px-2 py-1 text-sm shadow-sm focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </label>
          <label className="block">
            <span className="text-[11px] text-muted-foreground">Backoff (ms)</span>
            <input
              type="number"
              min={0}
              step={100}
              value={effective.backoffMs ?? 0}
              onChange={(e) => {
                const n = Math.max(0, Number.parseInt(e.target.value, 10) || 0);
                onChange({ ...effective, backoffMs: n });
              }}
              className="mt-0.5 block w-full rounded-md border border-border bg-card px-2 py-1 text-sm shadow-sm focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </label>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Per-step failure policy. 'halt' (default) stops the whole run on failure;
 * 'continue' records the error as the step's output so a downstream Router can
 * branch on success vs failure (e.g. `{{ steps.X.output.ok }}` is false).
 */
function ErrorHandling({
  value,
  onChange,
}: {
  value: 'halt' | 'continue';
  onChange: (next: 'halt' | 'continue') => void;
}) {
  return (
    <div className="border-t border-border pt-4">
      <h4 className="text-xs font-semibold text-foreground">On failure</h4>
      <p className="mb-1.5 text-[11px] text-muted-foreground">
        What happens if this step still fails after any retries.
      </p>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as 'halt' | 'continue')}
        className="block w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-sm shadow-sm focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
      >
        <option value="halt">Stop the flow (default)</option>
        <option value="continue">Continue &amp; expose the error (branch on it)</option>
      </select>
      {value === 'continue' ? (
        <p className="mt-1 text-[11px] text-muted-foreground">
          The step&apos;s output becomes{' '}
          <code className="text-primary">{'{ ok: false, error }'}</code>. Add a Router next and
          branch on <code className="text-primary">output.ok is false</code> for a failure path.
        </p>
      ) : null}
    </div>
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

/**
 * For catch-hook webhook triggers (no provider registration — e.g. Strapi),
 * provisions and shows the unguessable webhook URL to paste into the external
 * service. Self-hides for provider-registered webhooks (the API returns null).
 */
function WebhookUrlBlock({
  flowId,
  env,
  unitId,
  buildGraph,
}: {
  flowId: string;
  env: 'test' | 'live';
  /** Unit identity — re-provisions the URL when the trigger unit is swapped. */
  unitId: string;
  buildGraph?: () => unknown;
}) {
  const [copied, setCopied] = useState(false);
  const q = useQuery({
    queryKey: ['webhook-url', flowId, env, unitId],
    queryFn: () =>
      api<{ url: string | null; manual: boolean }>(`/api/flows/${flowId}/webhook-url`, {
        method: 'POST',
        body: JSON.stringify({ env, graph: buildGraph?.() }),
      }),
    enabled: Boolean(buildGraph),
    staleTime: 60_000,
    retry: false,
  });
  const url = q.data?.url;
  if (!url) return null;
  return (
    <div className="space-y-2 rounded-lg border border-primary/15 bg-accent px-3 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        Webhook URL
      </p>
      <p className="text-xs text-accent-foreground">
        Paste this into your service&apos;s webhook settings (e.g. Strapi → Settings → Webhooks),
        then send a test event. Open the <strong>Test</strong> tab to pull in the captured data.
      </p>
      <div className="flex items-center gap-2">
        <code className="flex-1 truncate rounded-md border border-border bg-card px-2 py-1.5 text-[11px]">
          {url}
        </code>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(url);
            setCopied(true);
            globalThis.setTimeout(() => {
              setCopied(false);
            }, 1500);
          }}
          className="shrink-0 rounded-md border border-border bg-card px-2 py-1.5 text-[11px] font-medium hover:bg-muted"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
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
                <span className="text-[11px] font-medium text-primary">
                  {schema.title ?? humanizeKey(key)}
                </span>
                <span className="text-[10px] text-muted-foreground">{schema.type ?? 'any'}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
