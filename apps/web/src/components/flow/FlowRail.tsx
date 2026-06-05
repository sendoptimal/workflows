'use client';

import { cn } from '../../lib/cn';
import type { BranchPathDraft, NodeDraft, TestStatus } from '../../lib/flow-types';

interface FlowRailProps {
  nodes: NodeDraft[];
  selectedId: string | null;
  statuses: Record<string, TestStatus>;
  onSelect: (id: string) => void;
  onInsertAt: (index: number) => void;
  onAddTrigger: () => void;
  onInsertRouter?: (index: number) => void;
  onAddBranch?: (routerNodeId: string) => void;
  onInsertInBranch?: (routerNodeId: string, branchId: string, index: number) => void;
  /** `${packKey}:${unitKey}` -> icon URL, resolved from the units catalog. */
  iconByUnit?: Record<string, string>;
}

/**
 * Zapier-style flow builder rail.
 *
 * Key UX principles:
 * - Each step shows WHAT app + WHAT it does (like "HTTP · Incoming Webhook")
 * - Clear data flow arrow between steps showing what passes to what
 * - Numbered steps so user knows the order
 * - Click a step → opens inspector to configure
 * - "+" between steps to insert
 */
export function FlowRail({
  nodes,
  selectedId,
  statuses,
  onSelect,
  onInsertAt,
  onAddTrigger,
  onInsertRouter,
  onAddBranch,
  onInsertInBranch,
  iconByUnit,
}: FlowRailProps) {
  if (nodes.length === 0) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center px-6 py-16">
        <EmptyTriggerCard onClick={onAddTrigger} />
        <DataFlowArrow label="then…" muted />
        <EmptyActionCard disabled />
      </div>
    );
  }

  const hasTriggerOnly = nodes.length === 1 && nodes[0]?.category === 'trigger';

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center px-6 py-10">
      {nodes.map((n, i) => {
        const isTrigger = i === 0 && n.category === 'trigger';
        const isRouter = !!n.branches;
        const status = statuses[n.id] ?? 'untested';
        const isLast = i === nodes.length - 1;
        const nextNode = nodes[i + 1];

        return (
          <div key={n.id} className="flex w-full flex-col items-center">
            <StepCard
              node={n}
              stepNumber={i + 1}
              isTrigger={isTrigger}
              isRouter={isRouter}
              status={status}
              selected={selectedId === n.id}
              iconUrl={iconByUnit?.[`${n.packKey}:${n.unitKey}`]}
              onSelect={() => { onSelect(n.id); }}
            />

            {/* Branch visualization inline */}
            {n.branches ? (
              <BranchGroup
                routerNodeId={n.id}
                branches={n.branches.paths}
                executionType={n.branches.executionType}
                selectedId={selectedId}
                statuses={statuses}
                onSelect={onSelect}
                onAddBranch={onAddBranch}
                onInsertInBranch={onInsertInBranch}
              />
            ) : null}

            {/* Data flow arrow + insert between steps */}
            {!isLast || hasTriggerOnly ? (
              <DataFlowArrow
                label={getArrowLabel(n, nextNode)}
                onInsertAction={() => { onInsertAt(i + 1); }}
                onInsertBranch={onInsertRouter ? () => { onInsertRouter(i + 1); } : undefined}
              />
            ) : (
              /* After last step — still allow adding */
              <DataFlowArrow
                label="add next step"
                onInsertAction={() => { onInsertAt(i + 1); }}
                onInsertBranch={onInsertRouter ? () => { onInsertRouter(i + 1); } : undefined}
                muted
              />
            )}
          </div>
        );
      })}

      {/* If only trigger, show the action placeholder */}
      {hasTriggerOnly ? (
        <EmptyActionCard onClick={() => { onInsertAt(1); }} />
      ) : null}
    </div>
  );
}

/** Describes what data flows between steps */
function getArrowLabel(current: NodeDraft, next: NodeDraft | undefined): string {
  if (!next) return 'add next step';
  if (current.category === 'trigger') return 'when triggered, do…';
  return 'then…';
}

// ─── Step Card ──────────────────────────────────────────────────────────────

function StepCard({
  node,
  stepNumber,
  isTrigger,
  isRouter,
  status,
  selected,
  iconUrl,
  onSelect,
}: {
  node: NodeDraft;
  stepNumber: number;
  isTrigger: boolean;
  isRouter: boolean;
  status: TestStatus;
  selected: boolean;
  iconUrl?: string;
  onSelect: () => void;
}) {
  const inputCount = Object.keys(node.inputs).length;
  const isConfigured = inputCount > 0 || isTrigger;

  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'group relative flex w-full items-center gap-4 rounded-xl border bg-card p-4 text-left transition-all duration-150',
        selected
          ? 'border-primary shadow-lg ring-2 ring-ring/30 scale-[1.01]'
          : 'border-border shadow-soft hover:border-muted-foreground/30 hover:shadow-card hover:scale-[1.005]',
      )}
    >
      {/* Left: Step icon (unit logo) or numbered tile */}
      <div className="flex flex-col items-center gap-1">
        {iconUrl ? (
          <span className="relative grid h-10 w-10 place-items-center rounded-xl bg-white ring-1 ring-border">
            <img src={iconUrl} alt="" className="h-7 w-7 object-contain" />
            <span className="absolute -left-1.5 -top-1.5 grid size-4 place-items-center rounded-full bg-foreground text-[9px] font-bold text-background">
              {stepNumber}
            </span>
          </span>
        ) : (
          <span className={cn(
            'flex h-10 w-10 items-center justify-center rounded-xl text-lg font-bold',
            isTrigger
              ? 'bg-orange-100 text-orange-600'
              : isRouter
                ? 'bg-violet-100 text-violet-600'
                : 'bg-blue-100 text-blue-600',
          )}>
            {stepNumber}
          </span>
        )}
        <span className={cn(
          'text-[9px] font-bold uppercase tracking-widest',
          isTrigger ? 'text-orange-500' : isRouter ? 'text-violet-500' : 'text-blue-500',
        )}>
          {isTrigger ? 'When' : isRouter ? 'If' : 'Do'}
        </span>
      </div>

      {/* Middle: App name + what it does */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13px] font-bold text-foreground">
            {node.displayName}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{node.packDisplayName}</span>
          <span className="text-muted-foreground/40">·</span>
          <span className="truncate font-mono text-[11px]">{node.unitKey}</span>
        </div>
        {/* Status line */}
        <div className="mt-1.5 flex items-center gap-2">
          {status === 'success' ? (
            <span className="flex items-center gap-1 text-[11px] font-medium text-success">
              <CheckIcon /> Tested & working
            </span>
          ) : status === 'error' ? (
            <span className="flex items-center gap-1 text-[11px] font-medium text-destructive">
              <XIcon /> Error — click to fix
            </span>
          ) : isConfigured ? (
            <span className="text-[11px] text-muted-foreground">
              {inputCount > 0 ? `${String(inputCount)} field${inputCount > 1 ? 's' : ''} configured` : 'Ready to test'}
            </span>
          ) : (
            <span className="text-[11px] font-medium text-warning">
              ⚠ Needs setup — click to configure
            </span>
          )}
        </div>
      </div>

      {/* Right: chevron */}
      <svg className="h-5 w-5 shrink-0 text-muted-foreground/40 group-hover:text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
      </svg>
    </button>
  );
}

// ─── Data Flow Arrow (the connection between steps) ─────────────────────────

function DataFlowArrow({
  label,
  onInsertAction,
  onInsertBranch,
  muted,
}: {
  label: string;
  onInsertAction?: () => void;
  onInsertBranch?: () => void;
  muted?: boolean;
}) {
  return (
    <div className="group relative flex w-full flex-col items-center py-2">
      {/* Vertical line */}
      <div className="flex h-4 items-center">
        <span className="h-full w-0.5 rounded-full bg-border" />
      </div>

      {/* Arrow + label + insert buttons */}
      <div className="flex items-center gap-2">
        {/* Down arrow */}
        <svg className={cn('h-4 w-4', muted ? 'text-muted-foreground/40' : 'text-muted-foreground/60')} fill="currentColor" viewBox="0 0 16 16">
          <path d="M8 1a.75.75 0 0 1 .75.75v10.19l2.72-2.72a.75.75 0 1 1 1.06 1.06l-4 4a.75.75 0 0 1-1.06 0l-4-4a.75.75 0 1 1 1.06-1.06l2.72 2.72V1.75A.75.75 0 0 1 8 1Z" />
        </svg>

        <span className={cn(
          'text-[11px] font-medium',
          muted ? 'text-muted-foreground/50' : 'text-muted-foreground',
        )}>
          {label}
        </span>

        {/* Insert buttons (appear on hover) */}
        {onInsertAction ? (
          <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={onInsertAction}
              className="flex h-6 items-center gap-1 rounded-full border border-border bg-card px-2 text-[10px] font-medium text-muted-foreground shadow-soft transition-colors hover:border-primary/40 hover:bg-accent hover:text-primary"
            >
              <PlusIcon /> action
            </button>
            {onInsertBranch ? (
              <button
                type="button"
                onClick={onInsertBranch}
                className="flex h-6 items-center gap-1 rounded-full border border-border bg-card px-2 text-[10px] font-medium text-muted-foreground shadow-soft transition-colors hover:border-violet-300 hover:bg-violet-50 hover:text-violet-600"
              >
                <BranchIcon /> branch
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Vertical line */}
      <div className="flex h-4 items-center">
        <span className="h-full w-0.5 rounded-full bg-border" />
      </div>
    </div>
  );
}

// ─── Empty Placeholder Cards ────────────────────────────────────────────────

function EmptyTriggerCard({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-center gap-4 rounded-xl border-2 border-dashed border-orange-200 bg-orange-50/30 p-5 text-left transition-all hover:border-orange-400 hover:bg-orange-50"
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-orange-100 text-orange-600">
        <svg className="h-6 w-6" fill="currentColor" viewBox="0 0 24 24">
          <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
        </svg>
      </div>
      <div className="flex-1">
        <div className="text-[9px] font-bold uppercase tracking-widest text-orange-500">
          Step 1 · When this happens…
        </div>
        <div className="mt-1 text-sm font-semibold text-slate-800">
          Choose a Trigger
        </div>
        <div className="mt-0.5 text-xs text-slate-500">
          Webhook, schedule, new record, email received…
        </div>
      </div>
      <svg className="h-5 w-5 text-slate-300 transition-transform group-hover:translate-x-1 group-hover:text-orange-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
      </svg>
    </button>
  );
}

function EmptyActionCard({ onClick, disabled }: { onClick?: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'group flex w-full items-center gap-4 rounded-xl border-2 border-dashed p-5 text-left transition-all',
        disabled
          ? 'cursor-not-allowed border-border bg-muted/40 opacity-60'
          : 'border-primary/25 bg-accent/40 hover:border-primary/50 hover:bg-accent',
      )}
    >
      <div className={cn(
        'flex h-12 w-12 items-center justify-center rounded-xl',
        disabled ? 'bg-muted text-muted-foreground' : 'bg-accent text-primary group-hover:bg-primary group-hover:text-primary-foreground',
      )}>
        <PlusIcon className="h-6 w-6" />
      </div>
      <div className="flex-1">
        <div className={cn(
          'text-[9px] font-bold uppercase tracking-widest',
          disabled ? 'text-muted-foreground' : 'text-primary',
        )}>
          Step 2 · Then do this…
        </div>
        <div className={cn(
          'mt-1 text-sm font-semibold',
          disabled ? 'text-muted-foreground' : 'text-foreground',
        )}>
          {disabled ? 'Choose a trigger first' : 'Add an Action'}
        </div>
        <div className={cn(
          'mt-0.5 text-xs',
          disabled ? 'text-muted-foreground/60' : 'text-muted-foreground',
        )}>
          {disabled ? '' : 'Send data, transform, call an API, branch…'}
        </div>
      </div>
      {!disabled ? (
        <svg className="h-5 w-5 text-slate-300 transition-transform group-hover:translate-x-1 group-hover:text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
      ) : null}
    </button>
  );
}

// ─── Branch Group ───────────────────────────────────────────────────────────

interface BranchGroupProps {
  routerNodeId: string;
  branches: BranchPathDraft[];
  executionType: 'first_match' | 'all_match';
  selectedId: string | null;
  statuses: Record<string, TestStatus>;
  onSelect: (id: string) => void;
  onAddBranch?: (routerNodeId: string) => void;
  onInsertInBranch?: (routerNodeId: string, branchId: string, index: number) => void;
}

function BranchGroup({
  routerNodeId,
  branches,
  executionType,
  selectedId,
  statuses,
  onSelect,
  onAddBranch,
  onInsertInBranch,
}: BranchGroupProps) {
  return (
    <div className="flex w-full flex-col items-center">
      {/* Mode caption on the trunk leaving the router */}
      <div className="flex h-3 items-center">
        <span className="h-full w-0.5 rounded-full bg-border" />
      </div>
      <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest text-violet-600 ring-1 ring-inset ring-violet-100">
        {executionType === 'all_match' ? 'run all matching' : 'run first match'}
      </span>
      <div className="flex h-3 items-center">
        <span className="h-full w-0.5 rounded-full bg-border" />
      </div>

      {/* Parallel paths — each runs independently, no forced convergence */}
      <div className="relative mx-auto w-fit">
        {/* split bar at the top only */}
        <div className="pointer-events-none absolute inset-x-22 top-0 h-0.5 rounded-full bg-border" aria-hidden />

        <div className="flex items-start justify-center gap-6">
          {branches.map((branch) => (
            <BranchColumn
              key={branch.id}
              routerNodeId={routerNodeId}
              branch={branch}
              selectedId={selectedId}
              statuses={statuses}
              onSelect={onSelect}
              onInsertInBranch={onInsertInBranch}
              onEditConditions={() => { onSelect(routerNodeId); }}
            />
          ))}
        </div>

        {onAddBranch ? (
          <button
            type="button"
            onClick={() => { onAddBranch(routerNodeId); }}
            className="absolute left-full top-6 ml-3 inline-flex -translate-y-1/2 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-violet-200 bg-card px-2.5 py-1 text-[10px] font-semibold text-violet-500 transition-colors hover:border-violet-400 hover:text-violet-700"
          >
            <PlusIcon className="h-2.5 w-2.5" /> Add path
          </button>
        ) : null}
      </div>
    </div>
  );
}

interface BranchColumnProps {
  routerNodeId: string;
  branch: BranchPathDraft;
  selectedId: string | null;
  statuses: Record<string, TestStatus>;
  onSelect: (id: string) => void;
  onInsertInBranch?: (routerNodeId: string, branchId: string, index: number) => void;
  onEditConditions: () => void;
}

/**
 * One path of the fork. Renders a condition header + a vertical mini-chain of
 * steps, with connector ticks at top and bottom that meet the split / merge
 * bars — so the path visibly belongs to the same flow rather than a nested one.
 */
function BranchColumn({
  routerNodeId,
  branch,
  selectedId,
  statuses,
  onSelect,
  onInsertInBranch,
  onEditConditions,
}: BranchColumnProps) {
  const isFallback = branch.conditions.length === 0;
  return (
    <div className="relative flex w-48 flex-col pt-4 pb-0">
      {/* top tick → split bar */}
      <span className="absolute left-1/2 top-0 h-4 w-0.5 -translate-x-1/2 rounded-full bg-border" aria-hidden />

      {/* condition header (click to edit conditions on the router) */}
      <button
        type="button"
        onClick={onEditConditions}
        className={cn(
          'mb-2 rounded-lg border px-2.5 py-1.5 text-center text-[11px] font-semibold transition-colors',
          isFallback
            ? 'border-border bg-muted text-muted-foreground hover:border-muted-foreground/40'
            : 'border-violet-200 bg-violet-50 text-violet-700 hover:border-violet-300',
        )}
      >
        <span className="flex items-center justify-center gap-1">
          <BranchIcon />
          {branch.name}
        </span>
        <span className="mt-0.5 block text-[9px] font-normal opacity-70">
          {isFallback
            ? 'Otherwise'
            : `if ${String(branch.conditions.length)} condition${branch.conditions.length > 1 ? 's' : ''}`}
        </span>
      </button>

      {/* step chain */}
      <div className="flex flex-col items-center">
        {branch.nodes.length === 0 ? (
          <button
            type="button"
            onClick={() => { onInsertInBranch?.(routerNodeId, branch.id, 0); }}
            className="w-full rounded-lg border border-dashed border-border px-2 py-2 text-[10px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
          >
            + Add step
          </button>
        ) : (
          branch.nodes.map((child, ci) => (
            <div key={child.id} className="group/step flex w-full flex-col items-center">
              {ci > 0 ? <span className="h-2 w-0.5 rounded-full bg-border" aria-hidden /> : null}
              <button
                type="button"
                onClick={() => { onSelect(child.id); }}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-[11px] transition-colors',
                  selectedId === child.id
                    ? 'border-primary bg-accent shadow-soft'
                    : 'border-border bg-card hover:border-muted-foreground/30',
                )}
              >
                <span className="grid size-4 shrink-0 place-items-center rounded bg-muted text-[8px] font-bold text-muted-foreground">
                  {ci + 1}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">{child.displayName}</span>
                {statuses[child.id] === 'success' ? <CheckIcon className="h-3 w-3 shrink-0 text-success" /> : null}
                {statuses[child.id] === 'error' ? <XIcon className="h-3 w-3 shrink-0 text-destructive" /> : null}
              </button>
              <button
                type="button"
                onClick={() => { onInsertInBranch?.(routerNodeId, branch.id, ci + 1); }}
                aria-label="Insert step"
                className="mt-1 inline-flex size-4 items-center justify-center rounded-full border border-border bg-card text-muted-foreground/50 opacity-0 transition-opacity hover:border-primary/40 hover:text-primary focus:opacity-100 group-hover/step:opacity-100"
              >
                <PlusIcon className="h-2.5 w-2.5" />
              </button>
            </div>
          ))
        )}
      </div>

    </div>
  );
}

// ─── Icons ──────────────────────────────────────────────────────────────────

function PlusIcon({ className }: { className?: string }) {
  return (
    <svg className={className ?? 'h-3 w-3'} fill="currentColor" viewBox="0 0 12 12">
      <path d="M6 1a1 1 0 0 1 1 1v3h3a1 1 0 1 1 0 2H7v3a1 1 0 1 1-2 0V7H2a1 1 0 1 1 0-2h3V2a1 1 0 0 1 1-1Z" />
    </svg>
  );
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg className={className ?? 'h-3 w-3'} fill="currentColor" viewBox="0 0 12 12">
      <path d="M10.28 2.28a.75.75 0 0 1 0 1.06l-5.25 5.25a.75.75 0 0 1-1.06 0L1.72 6.34a.75.75 0 1 1 1.06-1.06L4.5 7 9.22 2.28a.75.75 0 0 1 1.06 0Z" />
    </svg>
  );
}

function XIcon({ className }: { className?: string }) {
  return (
    <svg className={className ?? 'h-3 w-3'} fill="currentColor" viewBox="0 0 12 12">
      <path d="M3.28 3.28a.75.75 0 0 1 1.06 0L6 4.94l1.66-1.66a.75.75 0 1 1 1.06 1.06L7.06 6l1.66 1.66a.75.75 0 0 1-1.06 1.06L6 7.06 4.34 8.72a.75.75 0 0 1-1.06-1.06L4.94 6 3.28 4.34a.75.75 0 0 1 0-1.06Z" />
    </svg>
  );
}

function BranchIcon() {
  return (
    <svg className="h-3 w-3" fill="none" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M6 1v4M6 5L3 8M6 5l3 3M3 8v3M9 8v3" />
    </svg>
  );
}
