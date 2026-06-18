'use client';

import { useMemo, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Plus, Trash2, RefreshCw, Pencil, Plug } from 'lucide-react';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { useProjects } from '../../../lib/project-context';
import { connectionLabel, type ConnectionRow, type UnitsCatalog } from '../../../lib/flow-types';
import { Card, Skeleton } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { Badge } from '../../../components/ui/Badge';
import { Input } from '../../../components/ui/Input';
import { Modal } from '../../../components/ui/Modal';
import { useToast } from '../../../components/ui/Toast';
import { ConnectionCreateDialog } from '../../../components/flow/ConnectionPicker';

interface AppMeta {
  packKey: string;
  displayName: string;
  iconUrl?: string;
}

export default function ConnectionsPage() {
  const { current } = useProjects();
  const { success, error: toastError } = useToast();
  const projectId = current?.id ?? null;
  const isAdmin = current?.role !== 'viewer';

  const [env, setEnv] = useState<'test' | 'live'>('test');
  const [addOpen, setAddOpen] = useState(false);
  const [connectPack, setConnectPack] = useState<AppMeta | null>(null);
  const [reconnect, setReconnect] = useState<{ pack: AppMeta; name: string } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  const catalog = useQuery({
    queryKey: ['units'],
    queryFn: () => api<UnitsCatalog>('/api/units'),
    staleTime: 5 * 60_000,
  });

  // packKey -> { displayName, iconUrl } from the catalog.
  const appByPack = useMemo(() => {
    const m = new Map<string, AppMeta>();
    for (const u of catalog.data?.units ?? []) {
      if (!m.has(u.packKey)) {
        m.set(u.packKey, {
          packKey: u.packKey,
          displayName: u.packDisplayName,
          iconUrl: u.iconUrl,
        });
      }
    }
    return m;
  }, [catalog.data]);

  const apps = useMemo(
    () => Array.from(appByPack.values()).sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [appByPack],
  );

  const connQuery = useQuery({
    queryKey: ['connections', 'all', projectId, env],
    enabled: Boolean(projectId),
    queryFn: () =>
      api<{ connections: ConnectionRow[] }>(
        `/api/connections?projectId=${encodeURIComponent(projectId ?? '')}&env=${env}`,
      ).then((r) => r.connections),
  });

  const refresh = () => connQuery.refetch();

  const rename = useMutation({
    mutationFn: (vars: { id: string; name: string }) =>
      api(`/api/connections/${vars.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: vars.name }),
      }),
    onSuccess: async () => {
      success('Connection renamed');
      setRenaming(null);
      await refresh();
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Rename failed');
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/connections/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      success('Connection deleted');
      await refresh();
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Delete failed');
    },
  });

  if (!current) {
    return (
      <main className="mx-auto w-full max-w-4xl px-6 py-10">
        <Skeleton className="mb-8 h-9 w-48" />
        <Skeleton className="h-48 w-full rounded-2xl" />
      </main>
    );
  }

  const connections = connQuery.data ?? [];

  return (
    <main className="mx-auto w-full max-w-4xl px-6 py-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Connections</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Accounts you’ve connected for{' '}
            <span className="font-medium text-foreground">{current.name}</span>.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
            {(['test', 'live'] as const).map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => {
                  setEnv(e);
                }}
                className={cn(
                  'rounded-md px-2.5 py-1 font-medium capitalize transition-colors',
                  env === e
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {e}
              </button>
            ))}
          </div>
          <Button
            disabled={!isAdmin}
            onClick={() => {
              setAddOpen(true);
            }}
          >
            <Plus className="size-4" />
            Add connection
          </Button>
        </div>
      </div>

      {connQuery.isPending ? (
        <Card className="divide-y divide-border overflow-hidden p-0">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 px-5 py-4">
              <Skeleton className="size-10 rounded-xl" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-3 w-32" />
              </div>
            </div>
          ))}
        </Card>
      ) : connections.length === 0 ? (
        <Card className="border-dashed p-12 text-center">
          <span className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-brand-gradient text-white shadow-brand">
            <Plug className="size-7" />
          </span>
          <h2 className="text-base font-semibold">No {env} connections yet</h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
            Connect an account so your flows can call external apps.
          </p>
          <div className="mt-5 flex justify-center">
            <Button
              disabled={!isAdmin}
              onClick={() => {
                setAddOpen(true);
              }}
            >
              <Plus className="size-4" />
              Add connection
            </Button>
          </div>
        </Card>
      ) : (
        <Card className="divide-y divide-border overflow-hidden p-0">
          {connections.map((c) => {
            const app = appByPack.get(c.packKey);
            return (
              <div key={c.id} className="flex items-center gap-3 px-5 py-3.5">
                {app?.iconUrl ? (
                  <img
                    src={app.iconUrl}
                    alt=""
                    className="size-10 shrink-0 rounded-xl bg-white object-contain p-1.5 ring-1 ring-border"
                  />
                ) : (
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-xs font-semibold text-muted-foreground">
                    {(app?.displayName ?? c.packKey).slice(0, 2).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{connectionLabel(c)}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {app?.displayName ?? c.packKey} · {c.name} · updated {formatDate(c.updatedAt)}
                  </p>
                </div>
                <StatusBadge status={c.status} />
                {isAdmin ? (
                  <div className="flex items-center gap-0.5">
                    {c.authType === 'oauth2' && app ? (
                      <IconButton
                        label="Reconnect"
                        onClick={() => {
                          setReconnect({ pack: app, name: c.name });
                        }}
                      >
                        <RefreshCw className="size-4" />
                      </IconButton>
                    ) : null}
                    <IconButton
                      label="Rename"
                      onClick={() => {
                        setRenaming({ id: c.id, name: c.name });
                      }}
                    >
                      <Pencil className="size-4" />
                    </IconButton>
                    <IconButton
                      label="Delete"
                      danger
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete connection “${c.name}”? Flows using it will stop working.`,
                          )
                        ) {
                          remove.mutate(c.id);
                        }
                      }}
                    >
                      <Trash2 className="size-4" />
                    </IconButton>
                  </div>
                ) : null}
              </div>
            );
          })}
        </Card>
      )}

      {/* Add: pick an app */}
      <Modal
        open={addOpen}
        onClose={() => {
          setAddOpen(false);
        }}
        title="Add a connection"
        description="Choose an app to connect an account for."
      >
        <ul className="max-h-80 space-y-1 overflow-y-auto">
          {apps.map((a) => (
            <li key={a.packKey}>
              <button
                type="button"
                onClick={() => {
                  setAddOpen(false);
                  setConnectPack(a);
                }}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-secondary"
              >
                {a.iconUrl ? (
                  <img
                    src={a.iconUrl}
                    alt=""
                    className="size-8 shrink-0 rounded-md bg-white object-contain p-1 ring-1 ring-border"
                  />
                ) : (
                  <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-[10px] font-semibold text-muted-foreground">
                    {a.displayName.slice(0, 2).toUpperCase()}
                  </span>
                )}
                <span className="text-sm font-medium">{a.displayName}</span>
              </button>
            </li>
          ))}
        </ul>
      </Modal>

      {/* Rename */}
      <Modal
        open={renaming !== null}
        onClose={() => {
          setRenaming(null);
        }}
        title="Rename connection"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setRenaming(null);
              }}
            >
              Cancel
            </Button>
            <Button
              loading={rename.isPending}
              disabled={!renaming?.name.trim()}
              onClick={() => {
                if (renaming) rename.mutate({ id: renaming.id, name: renaming.name.trim() });
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <Input
          label="Connection name"
          autoFocus
          value={renaming?.name ?? ''}
          onChange={(e) => {
            setRenaming((r) => (r ? { ...r, name: e.target.value } : r));
          }}
        />
      </Modal>

      {/* Connect / reconnect dialogs (reuse the builder's flow) */}
      {connectPack && projectId ? (
        <ConnectionCreateDialog
          packKey={connectPack.packKey}
          packDisplayName={connectPack.displayName}
          projectId={projectId}
          env={env}
          reconnectName={null}
          onClose={() => {
            setConnectPack(null);
          }}
          onCreated={() => {
            setConnectPack(null);
            void refresh();
          }}
        />
      ) : null}
      {reconnect && projectId ? (
        <ConnectionCreateDialog
          packKey={reconnect.pack.packKey}
          packDisplayName={reconnect.pack.displayName}
          projectId={projectId}
          env={env}
          reconnectName={reconnect.name}
          onClose={() => {
            setReconnect(null);
          }}
          onCreated={() => {
            setReconnect(null);
            void refresh();
          }}
        />
      ) : null}
    </main>
  );
}

function IconButton({
  children,
  label,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors',
        danger
          ? 'hover:bg-destructive/10 hover:text-destructive'
          : 'hover:bg-secondary hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone = status === 'active' ? 'success' : status === 'expired' ? 'warning' : 'neutral';
  return (
    <Badge tone={tone} dot className="capitalize">
      {status}
    </Badge>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString();
}
