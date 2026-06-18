'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Workflow, ChevronRight } from 'lucide-react';
import { api } from '../../../lib/api';
import { Button } from '../../../components/ui/Button';
import { Card, Skeleton } from '../../../components/ui/Card';
import { Badge } from '../../../components/ui/Badge';
import { Input } from '../../../components/ui/Input';
import { Modal } from '../../../components/ui/Modal';
import { useToast } from '../../../components/ui/Toast';
import { useProjects } from '../../../lib/project-context';

interface Flow {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export default function DashboardPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { error: toastError, success } = useToast();
  const { current } = useProjects();
  const [modalOpen, setModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState<Flow | null>(null);

  const projectId = current?.id ?? null;

  const flowsQuery = useQuery({
    queryKey: ['flows', projectId],
    enabled: Boolean(projectId),
    queryFn: () =>
      api<{ flows: Flow[] }>(`/api/projects/${projectId ?? ''}/flows`).then((r) => r.flows),
  });

  const createFlow = useMutation({
    mutationFn: (name: string) =>
      api<{ flow: Flow }>(`/api/projects/${projectId ?? ''}/flows`, {
        method: 'POST',
        body: JSON.stringify({ name }),
      }),
    onSuccess: (res) => {
      success(`Created “${res.flow.name}”`);
      void queryClient.invalidateQueries({ queryKey: ['flows', projectId] });
      setModalOpen(false);
      setNewName('');
      router.push(`/flows/${res.flow.id}`);
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Could not create flow');
    },
  });

  const deleteFlow = useMutation({
    mutationFn: (flowId: string) => api<{ ok: true }>(`/api/flows/${flowId}`, { method: 'DELETE' }),
    onSuccess: (_, flowId) => {
      success('Flow deleted');
      setDeleteConfirm(null);
      void queryClient.invalidateQueries({ queryKey: ['flows', projectId] });
      // If currently viewing the deleted flow, go back to dashboard
      if (typeof window !== 'undefined' && window.location.pathname.includes(flowId)) {
        router.push('/dashboard');
      }
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Could not delete flow');
    },
  });

  const flowCount = flowsQuery.data?.length ?? 0;

  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
            {current ? (
              <Badge tone="brand">{current.slug}</Badge>
            ) : (
              <Skeleton className="h-5 w-28 rounded-full" />
            )}
          </div>
          <h1 className="text-3xl font-semibold tracking-tight">Your flows</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {flowsQuery.data
              ? flowCount === 0
                ? 'Create your first automation flow to get started.'
                : `${String(flowCount)} flow${flowCount === 1 ? '' : 's'} in this project.`
              : 'Loading your workspace…'}
          </p>
        </div>
        <Button
          disabled={!projectId}
          onClick={() => {
            setModalOpen(true);
          }}
        >
          <Plus className="size-4" />
          New flow
        </Button>
      </div>

      {flowsQuery.isPending ? (
        <FlowsSkeleton />
      ) : flowsQuery.isError ? (
        <Card className="border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">
          Could not load flows. Please try again.
        </Card>
      ) : flowsQuery.data && flowsQuery.data.length > 0 ? (
        <Card className="divide-y divide-border overflow-hidden p-0">
          {flowsQuery.data.map((flow) => (
            <div
              key={flow.id}
              className="group flex items-center gap-4 px-5 py-4 transition-colors hover:bg-accent/40"
            >
              <Link
                href={`/flows/${flow.id}`}
                prefetch
                className="flex flex-1 items-center gap-4 min-w-0"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-accent-foreground ring-1 ring-inset ring-primary/10 transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
                  <Workflow className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{flow.name}</p>
                  <p className="text-xs text-muted-foreground">
                    Updated {formatDate(flow.updatedAt)}
                  </p>
                </div>
                <StatusBadge status={flow.status} />
                <ChevronRight className="size-4 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
              </Link>
              {/* Delete button — appears on hover */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleteConfirm(flow);
                }}
                className="shrink-0 grid size-8 place-items-center rounded-lg text-muted-foreground/0 transition-colors group-hover:text-muted-foreground/50 hover:!text-destructive hover:bg-destructive/10"
                aria-label={`Delete "${flow.name}"`}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          ))}
        </Card>
      ) : (
        <Card className="relative overflow-hidden border-dashed p-12 text-center">
          <div className="pointer-events-none absolute inset-0 bg-dot-grid mask-[radial-gradient(ellipse_50%_60%_at_50%_30%,black,transparent)]" />
          <div className="relative">
            <span className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-brand-gradient text-white shadow-brand">
              <Workflow className="size-7" />
            </span>
            <h2 className="text-base font-semibold">No flows yet</h2>
            <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
              Flows let you connect triggers and actions into automated workflows. Create your first
              one to get started.
            </p>
            <div className="mt-5 flex justify-center">
              <Button
                onClick={() => {
                  setModalOpen(true);
                }}
              >
                <Plus className="size-4" />
                Create flow
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Delete confirmation */}
      <Modal
        open={deleteConfirm !== null}
        onClose={() => {
          setDeleteConfirm(null);
        }}
        title="Delete flow"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setDeleteConfirm(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleteFlow.isPending}
              onClick={() => {
                if (deleteConfirm) deleteFlow.mutate(deleteConfirm.id);
              }}
            >
              Delete permanently
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted-foreground">
          Are you sure you want to delete{' '}
          <span className="font-semibold text-foreground">"{deleteConfirm?.name}"</span>?
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          This will permanently delete all versions, deployments, and unregister any active
          webhooks. This action cannot be undone.
        </p>
      </Modal>

      <Modal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
        }}
        title="Create a new flow"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setModalOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button
              loading={createFlow.isPending}
              disabled={!newName.trim()}
              onClick={() => {
                createFlow.mutate(newName.trim());
              }}
            >
              Create
            </Button>
          </>
        }
      >
        <Input
          label="Flow name"
          autoFocus
          placeholder="e.g. Send welcome email"
          value={newName}
          onChange={(e) => {
            setNewName(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && newName.trim()) createFlow.mutate(newName.trim());
          }}
        />
      </Modal>
    </main>
  );
}

function FlowsSkeleton() {
  return (
    <Card className="divide-y divide-border overflow-hidden p-0">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-4">
          <Skeleton className="size-10 shrink-0 rounded-xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      ))}
    </Card>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === 'active'
      ? 'success'
      : status === 'error'
        ? 'danger'
        : status === 'paused'
          ? 'warning'
          : 'neutral';
  return (
    <Badge tone={tone} dot className="uppercase tracking-wide">
      {status}
    </Badge>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diff = Date.now() - d.getTime();
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${String(m)}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${String(h)}h ago`;
  return d.toLocaleDateString();
}
