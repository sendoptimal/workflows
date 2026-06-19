'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../../lib/api';
import { Button } from '../../../../components/ui/Button';
import { Skeleton } from '../../../../components/ui/Card';
import { useToast } from '../../../../components/ui/Toast';
import { cn } from '../../../../lib/cn';
import { humanizeKey } from '../../../../lib/humanize';
import { Play, Trash2 } from 'lucide-react';
import { Modal } from '../../../../components/ui/Modal';
import { FlowRail } from '../../../../components/flow/FlowRail';
import { UnitPickerDialog } from '../../../../components/flow/UnitPickerDialog';
import { StepInspectorDrawer } from '../../../../components/flow/StepInspectorDrawer';
import { RunResultsPanel } from '../../../../components/flow/RunResultsPanel';
import { RunHistoryPanel } from '../../../../components/flow/RunHistoryPanel';
import type {
  BranchConditionDraft,
  ConditionGroupDraft,
  FlowResponse,
  FlowVersion,
  InlineRunResponse,
  NodeDraft,
  RetryPolicyDraft,
  SerializedGraphNode,
  TestSample,
  TestStatus,
  UnitMeta,
  UnitsCatalog,
} from '../../../../lib/flow-types';

const randomId = (): string => `n_${Math.random().toString(36).slice(2, 10)}`;

interface SamplesResponse {
  samples: Record<string, TestSample>;
}

export default function FlowEditorPage() {
  const params = useParams<{ id: string }>();
  const flowId = params.id;
  const router = useRouter();
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();

  const [nodes, setNodes] = useState<NodeDraft[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Record<string, TestStatus>>({});
  const [picker, setPicker] = useState<{ mode: 'trigger' | 'action'; insertAt: number } | null>(
    null,
  );
  const [branchInsert, setBranchInsert] = useState<{
    routerNodeId: string;
    branchId: string;
    index: number;
  } | null>(null);
  const [runResult, setRunResult] = useState<InlineRunResponse | null>(null);
  const [replaceNodeId, setReplaceNodeId] = useState<string | null>(null);

  const flowQuery = useQuery({
    queryKey: ['flow', flowId],
    queryFn: () => api<FlowResponse>(`/api/flows/${flowId}`),
  });

  // Hydrate nodes from the latest version graph on first load. Done in an effect
  // (not the render body) so we never call setState during render, and it runs
  // exactly once — `hydrated` latches true so a later flow refetch (e.g. the
  // autosave success invalidation) can't re-apply the server graph over the
  // user's in-progress edits.
  useEffect(() => {
    if (!flowQuery.data || hydrated) return;
    const latest = flowQuery.data.versions[0];
    if (latest?.graph) {
      setNodes(orderNodes(latest.graph.startNodeId, latest.graph.nodes));
    }
    setHydrated(true);
  }, [flowQuery.data, hydrated]);

  const samplesQuery = useQuery({
    queryKey: ['flow-samples', flowId],
    queryFn: () => api<SamplesResponse>(`/api/flows/${flowId}/test-samples`),
    staleTime: 30_000,
  });
  const samples = samplesQuery.data?.samples ?? {};

  const saveSample = useMutation({
    mutationFn: ({ nodeId, output }: { nodeId: string; output: unknown }) =>
      api<{ ok: true }>(`/api/flows/${flowId}/test-samples/${nodeId}`, {
        method: 'PUT',
        body: JSON.stringify({ output }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['flow-samples', flowId] });
    },
  });

  // Drop a saved test sample server-side. Used when a node's unit is swapped
  // (the old sample belongs to a different app and must not resurface on reload).
  const deleteSample = useMutation({
    mutationFn: (nodeId: string) =>
      api<{ ok: true }>(`/api/flows/${flowId}/test-samples/${nodeId}`, { method: 'DELETE' }),
  });

  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const deleteFlow = useMutation({
    mutationFn: () => api<{ ok: true }>(`/api/flows/${flowId}`, { method: 'DELETE' }),
    onSuccess: () => {
      success('Flow deleted');
      router.push('/dashboard');
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Could not delete flow');
    },
  });
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set when the debounce fires while a save is in flight; drained in saveVersion's
  // onSettled to run exactly one trailing save with the latest nodes.
  const resaveQueued = useRef(false);

  const saveVersion = useMutation({
    mutationFn: () => {
      if (nodes.length === 0) throw new Error('Add at least one step');
      const graph = nodesToGraph(nodes);
      return api<{
        version: FlowVersion;
        webhook: { status: string; message?: string } | null;
      }>(`/api/flows/${flowId}/versions`, {
        method: 'POST',
        body: JSON.stringify({ graph, publish: false }),
      });
    },
    onSuccess: () => {
      setAutoSaveState('saved');
      setTimeout(() => {
        setAutoSaveState('idle');
      }, 2000);
      void queryClient.invalidateQueries({ queryKey: ['flow', flowId] });
    },
    onError: (err) => {
      setAutoSaveState('idle');
      const msg = err instanceof Error ? err.message : 'Failed';
      toastError(msg);
    },
    onSettled: () => {
      // A save finished. If edits arrived while it was in flight, run exactly one
      // more save now — capturing the latest `nodes` — so we never have two POSTs
      // racing (whose responses could land out of order and persist stale graph).
      if (resaveQueued.current) {
        resaveQueued.current = false;
        setAutoSaveState('saving');
        saveVersion.mutate();
      }
    },
  });

  // Auto-save the draft 1.5 s after the last node change. Skips the initial
  // hydration load. Saves are serialized: if one is already in flight when the
  // debounce fires, we queue a single follow-up (see onSettled) instead of
  // starting a second concurrent save.
  useEffect(() => {
    if (!hydrated || nodes.length === 0) return;
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = setTimeout(() => {
      if (saveVersion.isPending) {
        resaveQueued.current = true;
        return;
      }
      setAutoSaveState('saving');
      saveVersion.mutate();
    }, 1500);
    return () => {
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, hydrated]);

  const testRun = useMutation({
    mutationFn: () => {
      if (nodes.length === 0) throw new Error('Add at least one step');
      const graph = nodesToGraph(nodes);
      const trigger = nodes[0]?.category === 'trigger' ? nodes[0] : undefined;
      const triggerInput = trigger ? samples[trigger.id]?.output : undefined;
      return api<InlineRunResponse>(`/api/flows/${flowId}/test-run-inline`, {
        method: 'POST',
        body: JSON.stringify({ graph, triggerInput: triggerInput ?? {} }),
      });
    },
    onSuccess: (res) => {
      setRunResult(res);
      // Paint the rail from the real per-step projection.
      const next: Record<string, TestStatus> = {};
      for (const step of res.steps) {
        next[step.nodeId] =
          step.status === 'succeeded' ? 'success' : step.status === 'failed' ? 'error' : 'untested';
      }
      setStatuses(next);
      if (res.run.status === 'succeeded')
        success(`Run succeeded · ${res.steps.length} step${res.steps.length === 1 ? '' : 's'}`);
      else toastError(res.run.errorMessage ?? 'Run failed');
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Test run failed');
    },
  });

  const publish = useMutation({
    mutationFn: () => {
      if (nodes.length === 0) throw new Error('Add at least one step');
      const graph = nodesToGraph(nodes);
      return api<{
        version: FlowVersion;
        webhook: { status: string; message?: string } | null;
      }>(`/api/flows/${flowId}/versions`, {
        method: 'POST',
        body: JSON.stringify({ graph, publish: true }),
      });
    },
    onSuccess: (res) => {
      const wh = res.webhook;
      if (wh?.status === 'ok') {
        success(`Published v${res.version.version} · webhook active`);
      } else if (wh?.status === 'error') {
        toastError(
          `Published v${res.version.version} but webhook failed: ${wh.message ?? 'unknown'}`,
        );
      } else {
        success(`Published v${res.version.version}`);
      }
      void queryClient.invalidateQueries({ queryKey: ['flow', flowId] });
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Publish failed');
    },
  });

  // Find selected node and its upstream anywhere in the tree (top-level or nested inside branches).
  const { selected, upstream } = useMemo(() => {
    if (!selectedId) return { selected: null, upstream: [] as NodeDraft[] };
    const result = findNodeWithContext(nodes, selectedId);
    return result ?? { selected: null, upstream: [] as NodeDraft[] };
  }, [selectedId, nodes]);
  const runLabels = useMemo(() => collectLabels(nodes), [nodes]);

  const unitsCatalog = useQuery({
    queryKey: ['units'],
    queryFn: () => api<UnitsCatalog>('/api/units'),
    staleTime: 5 * 60_000,
  });
  const iconByUnit = useMemo(() => {
    const m: Record<string, string> = {};
    for (const u of unitsCatalog.data?.units ?? []) {
      if (u.iconUrl) m[`${u.packKey}:${u.unitKey}`] = u.iconUrl;
    }
    return m;
  }, [unitsCatalog.data]);

  const updateNode = useCallback((next: NodeDraft) => {
    setNodes((prev) => prev.map((n) => updateNodeRecursive(n, next)));
  }, []);

  const removeNode = useCallback((id: string) => {
    setNodes((prev) => prev.map((n) => removeNodeRecursive(n, id)).filter((n) => n.id !== id));
    setStatuses((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setSelectedId((cur) => (cur === id ? null : cur));
  }, []);

  function insertUnit(u: UnitMeta, at: number) {
    const draft: NodeDraft = {
      id: randomId(),
      packKey: u.packKey,
      packVersion: u.packVersion,
      unitKey: u.unitKey,
      unitVersion: u.defaultVersion,
      displayName: u.displayName,
      packDisplayName: u.packDisplayName,
      category: u.category,
      ...(u.description ? { description: u.description } : {}),
      inputs: {},
    };

    // If inserting into a branch
    if (branchInsert && at === -1) {
      const { routerNodeId, branchId, index } = branchInsert;
      setNodes((prev) =>
        prev.map((n) => {
          if (n.id !== routerNodeId || !n.branches) return n;
          return {
            ...n,
            branches: {
              ...n.branches,
              paths: n.branches.paths.map((p) => {
                if (p.id !== branchId) return p;
                const copy = [...p.nodes];
                copy.splice(index, 0, draft);
                return { ...p, nodes: copy };
              }),
            },
          };
        }),
      );
      setBranchInsert(null);
    } else {
      setNodes((prev) => {
        const copy = [...prev];
        copy.splice(at, 0, draft);
        return copy;
      });
    }
    setSelectedId(draft.id);
    setPicker(null);
  }

  /**
   * Swap a node's unit (app/event change) in place. Everything derived from the
   * old unit is reset so nothing leaks across the swap: inputs, connection, the
   * per-step retry/error overrides (tuned to the old unit), any router branches,
   * the test status, and the saved test sample (local cache + server).
   */
  function replaceUnitById(nodeId: string, u: UnitMeta) {
    const old = findNodeById(nodes, nodeId);
    if (!old) return;
    const next: NodeDraft = {
      ...old,
      packKey: u.packKey,
      packVersion: u.packVersion,
      unitKey: u.unitKey,
      unitVersion: u.defaultVersion,
      displayName: u.displayName,
      packDisplayName: u.packDisplayName,
      category: u.category,
      description: u.description,
      inputs: {},
      connectionId: undefined,
      retry: undefined,
      onError: undefined,
      branches: undefined,
    };
    setNodes((prev) => prev.map((n) => updateNodeRecursive(n, next)));
    setStatuses((prev) => {
      if (!(nodeId in prev)) return prev;
      const copy = { ...prev };
      delete copy[nodeId];
      return copy;
    });
    // Purge the saved test sample — it described the old unit's output. Clear
    // the cache immediately (so the inspector/test panel don't show stale data)
    // and delete it server-side so it doesn't come back on the next reload.
    queryClient.setQueryData<SamplesResponse>(['flow-samples', flowId], (cur) => {
      if (!cur?.samples[nodeId]) return cur;
      const { [nodeId]: _drop, ...rest } = cur.samples;
      return { samples: rest };
    });
    if (samples[nodeId]) deleteSample.mutate(nodeId);
  }

  function addBranchToNode(routerNodeId: string) {
    setNodes((prev) =>
      prev.map((n) => {
        if (n.id !== routerNodeId || !n.branches) return n;
        const newPath = {
          id: randomId(),
          name: `Path ${String(n.branches.paths.length + 1)}`,
          conditions: [],
          nodes: [],
        };
        return {
          ...n,
          branches: { ...n.branches, paths: [...n.branches.paths, newPath] },
        };
      }),
    );
  }

  function insertInBranch(routerNodeId: string, branchId: string, index: number) {
    // Open the unit picker with a special context for branch insertion
    setBranchInsert({ routerNodeId, branchId, index });
    setPicker({ mode: 'action', insertAt: -1 }); // -1 signals branch insert
  }

  function insertRouter(at: number) {
    const draft: NodeDraft = {
      id: randomId(),
      packKey: 'control',
      packVersion: '0.1.0',
      unitKey: 'router',
      displayName: 'Router',
      packDisplayName: 'Control',
      category: 'action',
      inputs: {},
      branches: {
        executionType: 'first_match',
        paths: [
          { id: randomId(), name: 'Path 1', conditions: [], nodes: [] },
          { id: randomId(), name: 'Fallback', conditions: [], nodes: [] },
        ],
      },
    };
    setNodes((prev) => {
      const copy = [...prev];
      copy.splice(at, 0, draft);
      return copy;
    });
    setSelectedId(draft.id);
  }

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex items-center justify-between border-b border-border bg-card px-6 py-3">
        <div className="flex min-w-0 items-center gap-3 text-sm">
          <Link
            href="/dashboard"
            className="text-muted-foreground transition-colors hover:text-foreground"
          >
            Flows
          </Link>
          <span className="text-muted-foreground/40">/</span>
          {flowQuery.data ? (
            <span className="truncate font-medium">{flowQuery.data.flow.name}</span>
          ) : (
            <Skeleton className="h-4 w-32" />
          )}
        </div>
        <div className="flex items-center gap-2">
          {/* Auto-save status */}
          <span
            className={cn(
              'text-xs transition-opacity',
              autoSaveState === 'idle' ? 'opacity-0' : 'opacity-100',
              autoSaveState === 'saving' ? 'text-muted-foreground' : 'text-success',
            )}
          >
            {autoSaveState === 'saving' ? 'Saving…' : '✓ Saved'}
          </span>
          <Button
            variant="secondary"
            size="sm"
            loading={testRun.isPending}
            disabled={testRun.isPending || nodes.length === 0}
            onClick={() => {
              testRun.mutate();
            }}
          >
            <Play className="size-3.5" />
            Test run
          </Button>
          <Button
            size="sm"
            loading={publish.isPending}
            disabled={publish.isPending || nodes.length === 0}
            onClick={() => {
              publish.mutate();
            }}
          >
            Publish
          </Button>
          <div className="mx-1 h-5 w-px bg-border" aria-hidden />
          <button
            type="button"
            title="Delete this flow"
            onClick={() => {
              setShowDeleteConfirm(true);
            }}
            className="grid size-8 place-items-center rounded-lg text-muted-foreground/50 transition-colors hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 className="size-4" />
          </button>
        </div>
      </header>

      <main className="flex flex-1 overflow-hidden">
        <section className="flex-1 overflow-y-auto">
          {flowQuery.isPending ? (
            <div className="mx-auto max-w-md space-y-3 pt-6">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : (
            <FlowRail
              nodes={nodes}
              selectedId={selectedId}
              statuses={statuses}
              iconByUnit={iconByUnit}
              onSelect={setSelectedId}
              onInsertAt={(at) => {
                setBranchInsert(null);
                setPicker({ mode: 'action', insertAt: at });
              }}
              onAddTrigger={() => {
                setPicker({ mode: 'trigger', insertAt: 0 });
              }}
              onInsertRouter={insertRouter}
              onAddBranch={addBranchToNode}
              onInsertInBranch={insertInBranch}
            />
          )}
        </section>

        <SummarySidebar flow={flowQuery.data} />
      </main>

      {runResult ? (
        <RunResultsPanel
          result={runResult}
          labels={runLabels}
          onClose={() => {
            setRunResult(null);
          }}
          onSelectNode={(id) => {
            setSelectedId(id);
          }}
        />
      ) : null}

      <UnitPickerDialog
        open={picker !== null}
        mode={picker?.mode ?? 'action'}
        onClose={() => {
          setPicker(null);
          setReplaceNodeId(null);
        }}
        onSelect={(u) => {
          if (replaceNodeId) {
            replaceUnitById(replaceNodeId, u);
            setReplaceNodeId(null);
            setPicker(null);
          } else if (picker) {
            insertUnit(u, picker.insertAt);
          }
        }}
      />

      {selected && picker === null ? (
        <StepInspectorDrawer
          open
          flowId={flowId}
          projectId={flowQuery.data?.flow.projectId ?? ''}
          env="test"
          node={selected}
          upstream={upstream}
          samples={samples}
          status={statuses[selected.id] ?? 'untested'}
          buildGraph={() => nodesToGraph(nodes)}
          onClose={() => {
            setSelectedId(null);
          }}
          onChange={updateNode}
          onTested={(status, sample) => {
            setStatuses((prev) => ({ ...prev, [selected.id]: status }));
            if (sample) {
              queryClient.setQueryData<SamplesResponse>(['flow-samples', flowId], (cur) => ({
                samples: {
                  ...(cur?.samples ?? {}),
                  [selected.id]: sample,
                },
              }));
            }
          }}
          onSaveSample={(output) => {
            saveSample.mutate({ nodeId: selected.id, output });
          }}
          onRemove={() => {
            removeNode(selected.id);
          }}
          onChangeUnit={(meta) => {
            replaceUnitById(selected.id, meta);
          }}
          onChangeApp={() => {
            setBranchInsert(null);
            setReplaceNodeId(selected.id);
            setPicker({
              mode: selected.category === 'trigger' ? 'trigger' : 'action',
              insertAt: 0,
            });
          }}
          onContinueToNext={() => {
            const allNodes = collectAllNodes(nodes);
            const idx = allNodes.findIndex((n) => n.id === selected.id);

            if (idx >= 0 && idx < allNodes.length - 1) {
              // There IS a next step — select it and open its inspector.
              setSelectedId(allNodes[idx + 1]!.id);
            } else {
              // No next step yet — close the current inspector and open the
              // action picker so the user can add the next step immediately.
              setSelectedId(null);
              setBranchInsert(null);
              setPicker({ mode: 'action', insertAt: allNodes.length });
            }
          }}
        />
      ) : null}

      {/* Delete flow confirmation */}
      <Modal
        open={showDeleteConfirm}
        onClose={() => {
          setShowDeleteConfirm(false);
        }}
        title="Delete flow"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setShowDeleteConfirm(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleteFlow.isPending}
              onClick={() => {
                deleteFlow.mutate();
              }}
            >
              Delete permanently
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted-foreground">
          Delete{' '}
          <span className="font-semibold text-foreground">
            "{flowQuery.data?.flow.name ?? 'this flow'}"
          </span>
          ? This will permanently remove the flow and unregister any active webhooks. This cannot be
          undone.
        </p>
      </Modal>
    </div>
  );
}

function SummarySidebar({ flow }: { flow: FlowResponse | undefined }) {
  if (!flow) return null;
  return (
    <aside className="hidden w-72 shrink-0 overflow-y-auto border-l border-border bg-card xl:block">
      <div className="border-b border-border">
        <RunHistoryPanel flowId={flow.flow.id} />
      </div>
      <div className="px-4 py-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Tips
        </h3>
        <ul className="mt-2 space-y-1.5 text-[11px] text-muted-foreground">
          <li>↑↓ to navigate the unit picker, ↵ to select.</li>
          <li>
            Click{' '}
            <span className="rounded bg-accent px-1 font-mono text-accent-foreground">fx</span>{' '}
            inside a field to pin an upstream value.
          </li>
          <li>Test each step to populate variables for later steps.</li>
        </ul>
      </div>
    </aside>
  );
}

/**
 * Flatten ALL nodes in execution order (top-level then each branch's children).
 * Used by "Continue to next step" to find the next node to configure.
 */
function collectAllNodes(nodes: NodeDraft[]): NodeDraft[] {
  const out: NodeDraft[] = [];
  for (const n of nodes) {
    out.push(n);
    if (n.branches) {
      for (const path of n.branches.paths) {
        out.push(...collectAllNodes(path.nodes));
      }
    }
  }
  return out;
}

/**
 * Find a node anywhere in the tree and return it together with all nodes that
 * execute before it (its "upstream" for the variable picker).
 *
 * Upstream = all top-level nodes before the router that contains this node,
 * plus all branch siblings that precede this node within the same path.
 */
function findNodeWithContext(
  topLevel: NodeDraft[],
  id: string,
): { selected: NodeDraft; upstream: NodeDraft[] } | null {
  // Search top-level first
  const topIdx = topLevel.findIndex((n) => n.id === id);
  if (topIdx >= 0) {
    return { selected: topLevel[topIdx]!, upstream: topLevel.slice(0, topIdx) };
  }
  // Search inside branch paths
  for (let ri = 0; ri < topLevel.length; ri++) {
    const router = topLevel[ri]!;
    if (!router.branches) continue;
    // All top-level nodes that run before the router are upstream for all branch children
    const beforeRouter = topLevel.slice(0, ri);
    for (const path of router.branches.paths) {
      for (let ni = 0; ni < path.nodes.length; ni++) {
        const n = path.nodes[ni]!;
        if (n.id === id) {
          return {
            selected: n,
            // upstream = nodes before router + siblings within branch that precede this node
            upstream: [...beforeRouter, ...path.nodes.slice(0, ni)],
          };
        }
        // Recurse deeper if the branch node itself has sub-branches
        if (n.branches) {
          const inner = findNodeWithContext([n, ...path.nodes.slice(ni + 1)], id);
          if (inner) {
            return {
              selected: inner.selected,
              upstream: [...beforeRouter, ...path.nodes.slice(0, ni), ...inner.upstream],
            };
          }
        }
      }
    }
  }
  return null;
}

/** Find a node anywhere in the tree (top-level or nested in a branch). */
function findNodeById(list: NodeDraft[], id: string): NodeDraft | null {
  for (const n of list) {
    if (n.id === id) return n;
    if (n.branches) {
      for (const p of n.branches.paths) {
        const found = findNodeById(p.nodes, id);
        if (found) return found;
      }
    }
  }
  return null;
}

/** Flatten all nodes (top-level + nested branch children) into a nodeId -> label map. */
function collectLabels(
  nodes: NodeDraft[],
): Record<string, { displayName: string; unitKey: string }> {
  const out: Record<string, { displayName: string; unitKey: string }> = {};
  function walk(list: NodeDraft[]): void {
    for (const n of list) {
      out[n.id] = { displayName: n.displayName, unitKey: n.unitKey };
      if (n.branches) {
        for (const p of n.branches.paths) walk(p.nodes);
      }
    }
  }
  walk(nodes);
  return out;
}

/** Recursively update a node anywhere in the tree (top-level or inside branches). */
function updateNodeRecursive(n: NodeDraft, updated: NodeDraft): NodeDraft {
  if (n.id === updated.id) return updated;
  if (!n.branches) return n;
  return {
    ...n,
    branches: {
      ...n.branches,
      paths: n.branches.paths.map((p) => ({
        ...p,
        nodes: p.nodes.map((child) => updateNodeRecursive(child, updated)),
      })),
    },
  };
}

/** Recursively remove a node from inside branches. */
function removeNodeRecursive(n: NodeDraft, id: string): NodeDraft {
  if (!n.branches) return n;
  return {
    ...n,
    branches: {
      ...n.branches,
      paths: n.branches.paths.map((p) => ({
        ...p,
        nodes: p.nodes
          .filter((child) => child.id !== id)
          .map((child) => removeNodeRecursive(child, id)),
      })),
    },
  };
}

function nodesToGraph(nodes: NodeDraft[]): {
  startNodeId: string;
  nodes: SerializedNode[];
} {
  return {
    startNodeId: nodes[0]!.id,
    nodes: nodes.map((n, i) => {
      const nextNode = nodes[i + 1];
      return serializeNode(n, nextNode?.id);
    }),
  };
}

interface SerializedNode {
  id: string;
  packKey: string;
  packVersion: string;
  unitKey: string;
  displayName?: string;
  category?: string;
  unitVersion?: number;
  connectionId?: string;
  inputs: unknown;
  next?: string;
  retry?: RetryPolicyDraft;
  onError?: 'halt' | 'continue';
  branches?: {
    executionType: string;
    paths: {
      id: string;
      name: string;
      conditionGroups?: ConditionGroupDraft[];
      conditions: BranchConditionDraft[];
      nodes: SerializedNode[];
    }[];
  };
}

function serializeNode(n: NodeDraft, nextId?: string): SerializedNode {
  return {
    id: n.id,
    packKey: n.packKey,
    packVersion: n.packVersion,
    unitKey: n.unitKey,
    displayName: n.displayName,
    category: n.category,
    ...(n.unitVersion !== undefined ? { unitVersion: n.unitVersion } : {}),
    ...(n.connectionId ? { connectionId: n.connectionId } : {}),
    inputs: n.inputs,
    ...(n.retry ? { retry: n.retry } : {}),
    ...(n.onError ? { onError: n.onError } : {}),
    ...(nextId ? { next: nextId } : {}),
    ...(n.branches
      ? {
          branches: {
            executionType: n.branches.executionType,
            paths: n.branches.paths.map((p) => ({
              id: p.id,
              name: p.name,
              // Persist the OR/AND group model (primary) AND the legacy flat list,
              // so configured conditions survive a save → reload round-trip.
              ...(p.conditionGroups ? { conditionGroups: p.conditionGroups } : {}),
              conditions: p.conditions,
              nodes: p.nodes.map((child, ci) => {
                const childNext = p.nodes[ci + 1];
                return serializeNode(child, childNext?.id);
              }),
            })),
          },
        }
      : {}),
  };
}

/**
 * Reconstruct an ordered NodeDraft[] from a saved graph by following
 * the linked-list `next` pointers starting from startNodeId.
 */
function orderNodes(startNodeId: string, raw: SerializedGraphNode[]): NodeDraft[] {
  const map = new Map<string, SerializedGraphNode>();
  for (const n of raw) map.set(n.id, n);

  const result: NodeDraft[] = [];
  let cursor: string | undefined = startNodeId;
  while (cursor) {
    const sn = map.get(cursor);
    if (!sn) break;
    result.push(graphNodeToDraft(sn));
    cursor = sn.next;
  }
  return result;
}

function graphNodeToDraft(sn: SerializedGraphNode): NodeDraft {
  return {
    id: sn.id,
    packKey: sn.packKey,
    packVersion: sn.packVersion,
    unitKey: sn.unitKey,
    unitVersion: sn.unitVersion,
    displayName: sn.displayName ?? humanizeKey(sn.unitKey),
    packDisplayName: humanizeKey(sn.packKey),
    category: sn.category ?? 'action',
    inputs: sn.inputs,
    connectionId: sn.connectionId,
    ...(sn.retry ? { retry: sn.retry } : {}),
    ...(sn.onError ? { onError: sn.onError } : {}),
    ...(sn.branches
      ? {
          branches: {
            executionType: sn.branches.executionType,
            paths: sn.branches.paths.map((p) => ({
              id: p.id,
              name: p.name,
              ...(p.conditionGroups ? { conditionGroups: p.conditionGroups } : {}),
              conditions: p.conditions,
              nodes: p.nodes.map(graphNodeToDraft),
            })),
          },
        }
      : {}),
  };
}
