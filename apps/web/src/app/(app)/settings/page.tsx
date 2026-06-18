'use client';

import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2, UserPlus } from 'lucide-react';
import { api } from '../../../lib/api';
import { useProjects } from '../../../lib/project-context';
import { Card } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { Input } from '../../../components/ui/Input';
import { Badge } from '../../../components/ui/Badge';
import { Skeleton } from '../../../components/ui/Card';
import { useToast } from '../../../components/ui/Toast';

type Role = 'admin' | 'editor' | 'viewer';

interface Member {
  userId: string;
  role: Role;
  name: string;
  email: string;
  joinedAt: string;
  isSelf: boolean;
}

const ROLE_TONE: Record<Role, 'brand' | 'neutral'> = {
  admin: 'brand',
  editor: 'neutral',
  viewer: 'neutral',
};

export default function SettingsPage() {
  const { current, refetch } = useProjects();
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const projectId = current?.id ?? null;
  const isAdmin = current?.role === 'admin';

  const [name, setName] = useState('');
  useEffect(() => {
    if (current) setName(current.name);
  }, [current]);

  const membersQuery = useQuery({
    queryKey: ['members', projectId],
    enabled: Boolean(projectId),
    queryFn: () =>
      api<{ members: Member[] }>(`/api/projects/${projectId ?? ''}/members`).then((r) => r.members),
  });

  const rename = useMutation({
    mutationFn: () =>
      api<{ project: { id: string; name: string } }>(`/api/projects/${projectId ?? ''}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim() }),
      }),
    onSuccess: async () => {
      success('Project renamed');
      await refetch();
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Rename failed');
    },
  });

  const invalidateMembers = () =>
    queryClient.invalidateQueries({ queryKey: ['members', projectId] });

  const addMember = useMutation({
    mutationFn: (vars: { email: string; role: Role }) =>
      api(`/api/projects/${projectId ?? ''}/members`, {
        method: 'POST',
        body: JSON.stringify(vars),
      }),
    onSuccess: async () => {
      success('Member added');
      await invalidateMembers();
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Could not add member');
    },
  });

  const changeRole = useMutation({
    mutationFn: (vars: { userId: string; role: Role }) =>
      api(`/api/projects/${projectId ?? ''}/members/${vars.userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: vars.role }),
      }),
    onSuccess: async () => {
      await invalidateMembers();
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Could not change role');
    },
  });

  const removeMember = useMutation({
    mutationFn: (userId: string) =>
      api(`/api/projects/${projectId ?? ''}/members/${userId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      success('Member removed');
      await invalidateMembers();
    },
    onError: (err) => {
      toastError(err instanceof Error ? err.message : 'Could not remove member');
    },
  });

  if (!current) {
    return (
      <main className="mx-auto w-full max-w-3xl px-6 py-10">
        <Skeleton className="mb-8 h-9 w-48" />
        <Skeleton className="h-48 w-full rounded-2xl" />
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-10">
      <div className="mb-8">
        <h1 className="text-3xl font-semibold tracking-tight">Project settings</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Manage <span className="font-medium text-foreground">{current.name}</span> and its
          members.
        </p>
      </div>

      {/* General */}
      <Card className="mb-6 p-6">
        <h2 className="text-base font-semibold">General</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">The project name and slug.</p>
        <div className="mt-4 flex items-end gap-3">
          <div className="flex-1">
            <Input
              label="Project name"
              value={name}
              disabled={!isAdmin}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </div>
          <Button
            loading={rename.isPending}
            disabled={!isAdmin || !name.trim() || name.trim() === current.name}
            onClick={() => {
              rename.mutate();
            }}
          >
            Save
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Slug <code className="rounded bg-muted px-1 py-0.5 font-mono">{current.slug}</code> can't
          be changed.
        </p>
      </Card>

      {/* Members */}
      <Card className="p-6">
        <h2 className="text-base font-semibold">Members</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          People with access to this project. Roles: <strong>admin</strong> manages members,{' '}
          <strong>editor</strong> builds flows, <strong>viewer</strong> reads only.
        </p>

        {isAdmin ? (
          <AddMemberForm pending={addMember.isPending} onAdd={(v) => addMember.mutate(v)} />
        ) : null}

        <div className="mt-5 divide-y divide-border rounded-xl border border-border">
          {membersQuery.isPending ? (
            [0, 1].map((i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-3">
                <Skeleton className="size-9 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-52" />
                </div>
              </div>
            ))
          ) : membersQuery.isError ? (
            <p className="px-4 py-6 text-center text-sm text-destructive">
              Could not load members.
            </p>
          ) : (
            (membersQuery.data ?? []).map((m) => (
              <div key={m.userId} className="flex items-center gap-3 px-4 py-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-gradient text-xs font-semibold text-white">
                  {initials(m.name || m.email)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {m.name || m.email}
                    {m.isSelf ? (
                      <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>
                    ) : null}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{m.email}</p>
                </div>
                {isAdmin && !m.isSelf ? (
                  <>
                    <select
                      value={m.role}
                      onChange={(e) => {
                        changeRole.mutate({ userId: m.userId, role: e.target.value as Role });
                      }}
                      className="h-8 rounded-lg border border-input bg-card px-2 text-xs text-foreground shadow-soft focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    >
                      <option value="admin">Admin</option>
                      <option value="editor">Editor</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button
                      type="button"
                      aria-label={`Remove ${m.email}`}
                      onClick={() => {
                        removeMember.mutate(m.userId);
                      }}
                      className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </>
                ) : (
                  <Badge tone={ROLE_TONE[m.role]} className="capitalize">
                    {m.role}
                  </Badge>
                )}
              </div>
            ))
          )}
        </div>
        {!isAdmin ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Only project admins can add or remove members.
          </p>
        ) : null}
      </Card>
    </main>
  );
}

function AddMemberForm({
  pending,
  onAdd,
}: {
  pending: boolean;
  onAdd: (vars: { email: string; role: Role }) => void;
}) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');

  function submit() {
    if (!email.trim()) return;
    onAdd({ email: email.trim(), role });
    setEmail('');
  }

  return (
    <div className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-dashed border-border bg-muted/40 p-3">
      <div className="min-w-[200px] flex-1">
        <Input
          label="Add by email"
          type="email"
          placeholder="teammate@company.com"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
          hint="They must already have an account."
        />
      </div>
      <select
        value={role}
        onChange={(e) => {
          setRole(e.target.value as Role);
        }}
        className="h-10 rounded-lg border border-input bg-card px-2.5 text-sm text-foreground shadow-soft focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        <option value="admin">Admin</option>
        <option value="editor">Editor</option>
        <option value="viewer">Viewer</option>
      </select>
      <Button loading={pending} disabled={!email.trim()} onClick={submit}>
        <UserPlus className="size-4" />
        Add
      </Button>
    </div>
  );
}

function initials(s: string): string {
  return s
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}
