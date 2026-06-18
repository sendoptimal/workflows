'use client';

import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { Button } from '../ui/Button';
import { useToast } from '../ui/Toast';
import { SchemaForm } from './SchemaForm';
import { connectionLabel, type ConnectionRow, type PackAuthOptions } from '../../lib/flow-types';

interface ConnectionPickerProps {
  packKey: string;
  packDisplayName: string;
  projectId: string;
  env: 'test' | 'live';
  required: boolean;
  value: string | undefined;
  onChange: (connectionId: string | undefined) => void;
}

/**
 * Inline connection chooser shown in the Setup tab when a unit declares
 * `auth`. Lists existing connections for the (org, project, env, packKey),
 * lets the user pick one or open a modal to create a new one.
 *
 * Create flow:
 *   - OAuth provider → window.open(`/api/oauth/start?...`) → popup posts
 *     `{ type: 'ncb.oauth.success', connectionId }` back via window.postMessage.
 *   - Non-OAuth scheme → SchemaForm of `scheme.fieldsSchema` → POST
 *     `/api/connections`.
 */
export function ConnectionPicker({
  packKey,
  packDisplayName,
  projectId,
  env,
  required,
  value,
  onChange,
}: ConnectionPickerProps) {
  const [creating, setCreating] = useState(false);

  const listQuery = useQuery({
    queryKey: ['connections', packKey, projectId, env],
    queryFn: () =>
      api<{ connections: ConnectionRow[] }>(
        `/api/connections?projectId=${encodeURIComponent(projectId)}&env=${env}&packKey=${encodeURIComponent(packKey)}`,
      ),
    staleTime: 30_000,
  });

  const connections = listQuery.data?.connections ?? [];
  const selectedConnection = connections.find((c) => c.id === value);
  const isExpired = selectedConnection?.status === 'expired';
  const [reconnectName, setReconnectName] = useState<string | null>(null);

  return (
    <div
      className={cn(
        'mb-5 rounded-lg border p-3',
        isExpired ? 'border-destructive/40 bg-destructive/5' : 'border-primary/20 bg-primary/5',
      )}
    >
      <div className="mb-2 flex items-center justify-between">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-foreground">
            Connection {required ? <span className="text-destructive">*</span> : null}
          </div>
          <div className={cn('text-[11px]', isExpired ? 'text-destructive' : 'text-primary')}>
            {isExpired
              ? '⚠️ Token expired — reconnect your account'
              : `Credential used to call ${packDisplayName}.`}
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (isExpired && selectedConnection) {
              setReconnectName(selectedConnection.name);
            }
            setCreating(true);
          }}
          className={cn(
            'text-xs font-medium',
            isExpired
              ? 'text-destructive hover:text-destructive/80'
              : 'text-primary hover:text-foreground',
          )}
        >
          {isExpired ? '↻ Reconnect' : '+ Add new'}
        </button>
      </div>
      {listQuery.isPending ? (
        <div className="text-xs text-muted-foreground">Loading…</div>
      ) : connections.length === 0 ? (
        <div className="rounded-md border border-dashed border-primary/30 bg-card px-3 py-3 text-center text-xs text-primary">
          No connections yet. Click <strong>+ Add new</strong> to create one.
        </div>
      ) : (
        <select
          value={value ?? ''}
          onChange={(e) => {
            onChange(e.target.value === '' ? undefined : e.target.value);
          }}
          className={cn(
            'block w-full rounded-md border bg-card px-2.5 py-1.5 text-sm shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30',
            isExpired
              ? 'border-destructive/50 text-destructive'
              : !value && required
                ? 'border-destructive/50'
                : 'border-border',
          )}
        >
          <option value="">Select connection…</option>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {connectionLabel(c)}
              {c.status === 'expired'
                ? ' ⚠️ (expired)'
                : c.status !== 'active'
                  ? ` (${c.status})`
                  : ''}
            </option>
          ))}
        </select>
      )}
      {creating ? (
        <ConnectionCreateDialog
          packKey={packKey}
          packDisplayName={packDisplayName}
          projectId={projectId}
          env={env}
          reconnectName={reconnectName}
          onClose={() => {
            setCreating(false);
            setReconnectName(null);
          }}
          onCreated={(id) => {
            onChange(id);
            setCreating(false);
            setReconnectName(null);
          }}
        />
      ) : null}
    </div>
  );
}

interface ConnectionCreateDialogProps {
  packKey: string;
  packDisplayName: string;
  projectId: string;
  env: 'test' | 'live';
  reconnectName: string | null;
  onClose: () => void;
  onCreated: (connectionId: string) => void;
}

export function ConnectionCreateDialog({
  packKey,
  packDisplayName,
  projectId,
  env,
  reconnectName,
  onClose,
  onCreated,
}: ConnectionCreateDialogProps) {
  const { error: toastError } = useToast();
  const queryClient = useQueryClient();

  const authQuery = useQuery({
    queryKey: ['pack-auth-options', packKey, projectId],
    queryFn: () =>
      api<PackAuthOptions>(
        `/api/connections/auth/${encodeURIComponent(packKey)}?projectId=${encodeURIComponent(projectId)}`,
      ),
  });

  const [chosen, setChosen] = useState<
    { kind: 'oauth'; providerKey: string } | { kind: 'scheme'; schemeKey: string } | null
  >(null);

  const options = authQuery.data;
  const totalOptions = (options?.oauthProviders.length ?? 0) + (options?.authSchemes.length ?? 0);

  // Auto-select if exactly one option exists.
  useEffect(() => {
    if (!options || chosen) return;
    if (totalOptions === 1) {
      if (options.oauthProviders.length === 1) {
        setChosen({ kind: 'oauth', providerKey: options.oauthProviders[0]!.key });
      } else if (options.authSchemes.length === 1) {
        setChosen({ kind: 'scheme', schemeKey: options.authSchemes[0]!.key });
      }
    }
  }, [options, chosen, totalOptions]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/40 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl bg-card p-5 shadow-xl">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h3 className="text-base font-semibold">Connect to {packDisplayName}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Credentials are encrypted at rest and only decrypted when a step runs.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {authQuery.isPending ? (
          <div className="text-xs text-muted-foreground">Loading…</div>
        ) : authQuery.isError ? (
          <div className="text-xs text-destructive">
            {authQuery.error instanceof Error
              ? authQuery.error.message
              : 'Failed to load auth options'}
          </div>
        ) : totalOptions === 0 ? (
          <div className="rounded-md border border-warning/30 bg-warning/10 px-3 py-3 text-xs text-warning">
            This pack hasn&apos;t declared any auth schemes. Add one to the pack&apos;s
            <code className="mx-1 rounded bg-card px-1 py-0.5">defineUnitPack</code> with
            <code className="mx-1 rounded bg-card px-1 py-0.5">oauthProviders</code> or
            <code className="mx-1 rounded bg-card px-1 py-0.5">authSchemes</code>.
          </div>
        ) : chosen ? (
          chosen.kind === 'oauth' ? (
            <OAuthFlow
              packKey={packKey}
              providerKey={chosen.providerKey}
              projectId={projectId}
              env={env}
              reconnectName={reconnectName}
              onCreated={(id) => {
                void queryClient.invalidateQueries({
                  queryKey: ['connections', packKey, projectId, env],
                });
                onCreated(id);
              }}
              onCancel={() => {
                setChosen(null);
              }}
            />
          ) : (
            <SchemeForm
              packKey={packKey}
              scheme={options!.authSchemes.find((s) => s.key === chosen.schemeKey)!}
              projectId={projectId}
              env={env}
              onCreated={(id) => {
                void queryClient.invalidateQueries({
                  queryKey: ['connections', packKey, projectId, env],
                });
                onCreated(id);
              }}
              onError={(m) => {
                toastError(m);
              }}
              onCancel={() => {
                setChosen(null);
              }}
            />
          )
        ) : (
          <ul className="space-y-2">
            {options!.oauthProviders.map((p) => (
              <li key={`o:${p.key}`}>
                <button
                  type="button"
                  onClick={() => {
                    setChosen({ kind: 'oauth', providerKey: p.key });
                  }}
                  className="flex w-full items-center justify-between rounded-md border border-border px-3 py-2 text-left text-sm transition hover:border-ring hover:bg-muted/50"
                >
                  <div>
                    <div className="font-medium">{p.displayName}</div>
                    <div className="text-[11px] text-muted-foreground">
                      OAuth 2.0 · {p.scopes.length} scope{p.scopes.length === 1 ? '' : 's'}
                    </div>
                  </div>
                  <span className="text-xs text-muted-foreground">→</span>
                </button>
              </li>
            ))}
            {options!.authSchemes.map((s) => (
              <li key={`s:${s.key}`}>
                <button
                  type="button"
                  onClick={() => {
                    setChosen({ kind: 'scheme', schemeKey: s.key });
                  }}
                  className="flex w-full items-center justify-between rounded-md border border-border px-3 py-2 text-left text-sm transition hover:border-ring hover:bg-muted/50"
                >
                  <div>
                    <div className="font-medium">{s.displayName}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {s.type.toUpperCase()}
                      {s.description ? ` · ${s.description}` : ''}
                    </div>
                  </div>
                  <span className="text-xs text-muted-foreground">→</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function OAuthFlow({
  packKey,
  providerKey,
  projectId,
  env,
  reconnectName,
  onCreated,
  onCancel,
}: {
  packKey: string;
  providerKey: string;
  projectId: string;
  env: 'test' | 'live';
  reconnectName: string | null;
  onCreated: (connectionId: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(reconnectName ?? '');
  const [status, setStatus] = useState<'idle' | 'pending' | 'error'>('idle');
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Auto-launch OAuth popup immediately if reconnecting (name already known)
  const [autoLaunched, setAutoLaunched] = useState(false);
  useEffect(() => {
    if (reconnectName && !autoLaunched) {
      setAutoLaunched(true);
      launchOAuth();
    }
  }, [reconnectName]);

  function launchOAuth() {
    const n = reconnectName ?? name.trim();
    if (!n) {
      setErrMsg('Give this connection a name first.');
      return;
    }
    setErrMsg(null);
    setStatus('pending');
    const url =
      `/api/oauth/start` +
      `?packKey=${encodeURIComponent(packKey)}` +
      `&providerKey=${encodeURIComponent(providerKey)}` +
      `&projectId=${encodeURIComponent(projectId)}` +
      `&env=${env}` +
      `&connectionName=${encodeURIComponent(n)}`;
    const popup = window.open(url, 'ncb-oauth', 'width=540,height=720');
    if (!popup) {
      setStatus('error');
      setErrMsg('Popup blocked. Allow popups for this site and try again.');
      return;
    }
    // Validate by message content (the server-issued connectionId), NOT by
    // `e.source === popup`: the popup self-closes right after posting, which
    // neutralises its source reference and would drop the message.
    const handler = (e: MessageEvent) => {
      const data = e.data as { type?: string; connectionId?: string };
      if (data.type === 'ncb.oauth.success' && typeof data.connectionId === 'string') {
        window.removeEventListener('message', handler);
        window.clearInterval(closedPoll);
        try {
          popup.close();
        } catch {
          /* already closed */
        }
        onCreated(data.connectionId);
      }
    };
    window.addEventListener('message', handler);
    const closedPoll = window.setInterval(() => {
      if (!popup.closed) return;
      window.clearInterval(closedPoll);
      // Grace period: the popup closes immediately after postMessage, so wait
      // briefly for a trailing message before tearing the listener down.
      window.setTimeout(() => {
        window.removeEventListener('message', handler);
        setStatus((s) => (s === 'pending' ? 'idle' : s));
      }, 1500);
    }, 500);
  }

  return (
    <div className="space-y-3">
      <label className="block text-xs font-medium text-muted-foreground">
        Connection name
        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          placeholder="e.g. Acme Production"
          className="mt-1 block w-full rounded-md border border-border px-2.5 py-1.5 text-sm shadow-sm focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
        />
      </label>
      {errMsg ? <p className="text-xs text-destructive">{errMsg}</p> : null}
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="secondary" size="sm" onClick={onCancel}>
          Back
        </Button>
        <Button size="sm" loading={status === 'pending'} onClick={launchOAuth}>
          {status === 'pending' ? 'Waiting for OAuth…' : 'Sign in'}
        </Button>
      </div>
    </div>
  );
}

function SchemeForm({
  packKey,
  scheme,
  projectId,
  env,
  onCreated,
  onError,
  onCancel,
}: {
  packKey: string;
  scheme: PackAuthOptions['authSchemes'][number];
  projectId: string;
  env: 'test' | 'live';
  onCreated: (connectionId: string) => void;
  onError: (message: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [fields, setFields] = useState<Record<string, unknown>>({});

  const create = useMutation({
    mutationFn: () =>
      api<{ id: string; version: number }>('/api/connections', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          env,
          packKey,
          authSchemeKey: scheme.key,
          name: name.trim(),
          fields,
        }),
      }),
    onSuccess: (res) => {
      onCreated(res.id);
    },
    onError: (err) => {
      onError(err instanceof Error ? err.message : 'Failed to create connection');
    },
  });

  const disabled = !name.trim() || create.isPending;

  return (
    <div className="space-y-3">
      <label className="block text-xs font-medium text-muted-foreground">
        Connection name
        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          placeholder="e.g. Acme Production"
          className="mt-1 block w-full rounded-md border border-border px-2.5 py-1.5 text-sm shadow-sm focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/30"
        />
      </label>
      <div className="rounded-md border border-border p-3">
        <SchemaForm
          schema={scheme.fieldsSchema}
          value={fields}
          onChange={setFields}
          upstream={[]}
          samples={{}}
        />
      </div>
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="secondary" size="sm" onClick={onCancel}>
          Back
        </Button>
        <Button
          size="sm"
          disabled={disabled}
          loading={create.isPending}
          onClick={() => {
            create.mutate();
          }}
        >
          Save connection
        </Button>
      </div>
    </div>
  );
}
