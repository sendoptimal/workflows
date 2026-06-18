'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import type { UnitMeta, UnitsCatalog } from '../../lib/flow-types';

interface UnitPickerDialogProps {
  open: boolean;
  /** When 'trigger', filters to category=trigger; otherwise excludes triggers. */
  mode: 'trigger' | 'action';
  onClose: () => void;
  onSelect: (unit: UnitMeta) => void;
}

interface AppEntry {
  id: string; // `${packKey}:${packVersion}`
  packKey: string;
  packVersion: string;
  packDisplayName: string;
  iconUrl?: string;
  count: number;
}

/**
 * Zapier-style picker: choose an integration (app) first, then the specific
 * trigger/action within it. A search box short-circuits straight to matching
 * actions across every app. Keyboard navigable.
 */
export function UnitPickerDialog({ open, mode, onClose, onSelect }: UnitPickerDialogProps) {
  const catalogQuery = useQuery({
    queryKey: ['units'],
    queryFn: () => api<UnitsCatalog>('/api/units'),
    staleTime: 5 * 60_000,
    enabled: open,
  });

  const [query, setQuery] = useState('');
  const [selectedPack, setSelectedPack] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedPack(null);
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const inMode = useMemo<UnitMeta[]>(
    () =>
      (catalogQuery.data?.units ?? []).filter((u) =>
        mode === 'trigger' ? u.category === 'trigger' : u.category !== 'trigger',
      ),
    [catalogQuery.data, mode],
  );

  const apps = useMemo<AppEntry[]>(() => {
    const m = new Map<string, AppEntry>();
    for (const u of inMode) {
      const id = `${u.packKey}:${u.packVersion}`;
      const e = m.get(id);
      if (e) e.count += 1;
      else
        m.set(id, {
          id,
          packKey: u.packKey,
          packVersion: u.packVersion,
          packDisplayName: u.packDisplayName,
          iconUrl: u.iconUrl,
          count: 1,
        });
    }
    return Array.from(m.values()).sort((a, b) =>
      a.packDisplayName.localeCompare(b.packDisplayName),
    );
  }, [inMode]);

  const view: 'apps' | 'actions' | 'search' = query.trim()
    ? 'search'
    : selectedPack
      ? 'actions'
      : 'apps';

  const searchResults = useMemo<UnitMeta[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return inMode
      .map((u) => {
        const hay =
          `${u.displayName} ${u.packDisplayName} ${u.packKey} ${u.unitKey} ${u.description ?? ''}`.toLowerCase();
        const idx = hay.indexOf(q);
        return { u, score: idx === -1 ? -1 : 1000 - idx };
      })
      .filter((r) => r.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.u);
  }, [inMode, query]);

  const packUnits = useMemo<UnitMeta[]>(
    () =>
      selectedPack ? inMode.filter((u) => `${u.packKey}:${u.packVersion}` === selectedPack) : [],
    [inMode, selectedPack],
  );

  const activeApp = apps.find((a) => a.id === selectedPack) ?? null;
  const navCount =
    view === 'apps' ? apps.length : view === 'actions' ? packUnits.length : searchResults.length;

  // Reset the cursor whenever the visible list changes.
  useEffect(() => {
    setActive(0);
  }, [view, selectedPack, query]);

  useEffect(() => {
    if (active >= navCount) setActive(Math.max(0, navCount - 1));
  }, [navCount, active]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (view === 'actions') setSelectedPack(null);
        else onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive((i) => Math.min(navCount - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (view === 'apps') {
          const app = apps[active];
          if (app) setSelectedPack(app.id);
        } else {
          const pick = (view === 'actions' ? packUnits : searchResults)[active];
          if (pick) onSelect(pick);
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [open, view, apps, packUnits, searchResults, active, navCount, onClose, onSelect]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${String(active)}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [active, view]);

  if (!open) return null;

  const noun = mode === 'trigger' ? 'triggers' : 'actions';

  return (
    <>
      {/* Backdrop — dims everything; the picker is the only overlay on screen. */}
      <div
        className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-[1px] animate-in fade-in-0"
        onClick={onClose}
        aria-hidden
      />
      {/* Panel — a single centered command palette. The inspector drawer is
          unmounted while this is open, so there is never a competing overlap. */}
      <div
        className={cn(
          'fixed left-1/2 top-1/2 z-50 flex max-h-[78vh] w-[480px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-float',
          'animate-in fade-in-0 zoom-in-95 duration-150',
        )}
        role="dialog"
        aria-modal="true"
      >
        <header className="flex items-center gap-2 border-b border-border px-4 py-3">
          {view === 'actions' ? (
            <button
              type="button"
              onClick={() => {
                setSelectedPack(null);
              }}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <ChevronLeft className="size-4" />
              Apps
            </button>
          ) : (
            <Search className="size-4 text-muted-foreground" />
          )}
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            placeholder={
              view === 'actions' && activeApp
                ? `Search ${activeApp.packDisplayName}…`
                : `Search ${noun} across all apps…`
            }
            className="h-8 flex-1 bg-transparent text-sm placeholder:text-muted-foreground focus:outline-none"
          />
          <kbd className="rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            esc
          </kbd>
        </header>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-2">
          {catalogQuery.isPending ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">Loading…</p>
          ) : view === 'apps' ? (
            apps.length === 0 ? (
              <Empty text={`No integrations with ${noun} yet.`} />
            ) : (
              <AppsList
                apps={apps}
                active={active}
                setActive={setActive}
                onPick={(a) => {
                  setSelectedPack(a.id);
                }}
              />
            )
          ) : view === 'actions' ? (
            <ActionsList
              app={activeApp}
              units={packUnits}
              active={active}
              setActive={setActive}
              onSelect={onSelect}
            />
          ) : searchResults.length === 0 ? (
            <Empty text={`No ${noun} match “${query}”.`} />
          ) : (
            <SearchList
              units={searchResults}
              active={active}
              setActive={setActive}
              onSelect={onSelect}
            />
          )}
        </div>

        <footer className="flex items-center justify-between border-t border-border bg-muted/50 px-4 py-2 text-[11px] text-muted-foreground">
          <span>
            {view === 'apps'
              ? `${String(apps.length)} integration${apps.length === 1 ? '' : 's'}`
              : `${String(navCount)} ${noun}`}
          </span>
          <span className="flex items-center gap-3">
            <span>
              <kbd className="rounded border border-border bg-card px-1 py-0.5">↑</kbd>{' '}
              <kbd className="rounded border border-border bg-card px-1 py-0.5">↓</kbd> navigate
            </span>
            <span>
              <kbd className="rounded border border-border bg-card px-1 py-0.5">↵</kbd>{' '}
              {view === 'apps' ? 'open' : 'select'}
            </span>
          </span>
        </footer>
      </div>
    </>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="px-3 py-6 text-center text-sm text-muted-foreground">{text}</p>;
}

function UnitIcon({
  iconUrl,
  fallback,
  className,
}: {
  iconUrl?: string;
  fallback: string;
  className?: string;
}) {
  return iconUrl ? (
    <img
      src={iconUrl}
      alt=""
      className={cn('rounded-md bg-white object-contain p-1 ring-1 ring-border', className)}
    />
  ) : (
    <span
      className={cn(
        'grid place-items-center rounded-md bg-muted text-[10px] font-semibold uppercase text-muted-foreground',
        className,
      )}
    >
      {fallback.slice(0, 2)}
    </span>
  );
}

function AppsList({
  apps,
  active,
  setActive,
  onPick,
}: {
  apps: AppEntry[];
  active: number;
  setActive: (n: number) => void;
  onPick: (a: AppEntry) => void;
}) {
  return (
    <ul>
      {apps.map((a, i) => (
        <li key={a.id}>
          <button
            type="button"
            data-idx={i}
            onMouseEnter={() => {
              setActive(i);
            }}
            onClick={() => {
              onPick(a);
            }}
            className={cn(
              'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
              i === active ? 'bg-secondary' : 'hover:bg-muted/50',
            )}
          >
            <UnitIcon
              iconUrl={a.iconUrl}
              fallback={a.packDisplayName}
              className="size-9 shrink-0"
            />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{a.packDisplayName}</span>
              <span className="block text-xs text-muted-foreground">
                {a.count} {a.count === 1 ? 'option' : 'options'}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function ActionsList({
  app,
  units,
  active,
  setActive,
  onSelect,
}: {
  app: AppEntry | null;
  units: UnitMeta[];
  active: number;
  setActive: (n: number) => void;
  onSelect: (u: UnitMeta) => void;
}) {
  return (
    <div>
      {app ? (
        <div className="mb-2 flex items-center gap-2.5 px-3 pt-1">
          <UnitIcon
            iconUrl={app.iconUrl}
            fallback={app.packDisplayName}
            className="size-6 shrink-0"
          />
          <span className="text-sm font-semibold">{app.packDisplayName}</span>
        </div>
      ) : null}
      <ul>
        {units.map((u, i) => (
          <UnitRow
            key={`${u.packKey}/${u.packVersion}/${u.unitKey}`}
            u={u}
            idx={i}
            active={active}
            setActive={setActive}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </div>
  );
}

function SearchList({
  units,
  active,
  setActive,
  onSelect,
}: {
  units: UnitMeta[];
  active: number;
  setActive: (n: number) => void;
  onSelect: (u: UnitMeta) => void;
}) {
  return (
    <ul>
      {units.map((u, i) => (
        <UnitRow
          key={`${u.packKey}/${u.packVersion}/${u.unitKey}`}
          u={u}
          idx={i}
          active={active}
          setActive={setActive}
          onSelect={onSelect}
          showPack
        />
      ))}
    </ul>
  );
}

function UnitRow({
  u,
  idx,
  active,
  setActive,
  onSelect,
  showPack,
}: {
  u: UnitMeta;
  idx: number;
  active: number;
  setActive: (n: number) => void;
  onSelect: (u: UnitMeta) => void;
  showPack?: boolean;
}) {
  const isActive = idx === active;
  return (
    <li>
      <button
        type="button"
        data-idx={idx}
        onMouseEnter={() => {
          setActive(idx);
        }}
        onClick={() => {
          onSelect(u);
        }}
        className={cn(
          'flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left transition-colors',
          isActive ? 'bg-primary text-primary-foreground' : 'hover:bg-muted/50',
        )}
      >
        <UnitIcon iconUrl={u.iconUrl} fallback={u.unitKey} className="mt-0.5 size-8 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{u.displayName}</span>
          <span
            className={cn(
              'mt-0.5 line-clamp-1 block text-xs',
              isActive ? 'text-primary-foreground/70' : 'text-muted-foreground',
            )}
          >
            {showPack ? `${u.packDisplayName} · ` : ''}
            {u.description ?? u.unitKey}
          </span>
        </span>
        <span
          className={cn(
            'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium',
            isActive
              ? 'bg-primary-foreground/15 text-primary-foreground/80'
              : 'bg-muted text-muted-foreground',
          )}
        >
          {u.category}
        </span>
      </button>
    </li>
  );
}
