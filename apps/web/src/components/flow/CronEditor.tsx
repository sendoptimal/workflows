'use client';

import { useEffect, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import {
  DOW_LABELS,
  TIMEZONES,
  buildCron,
  coerceConfig,
  describeSchedule,
  ordinal,
  pad,
  tz,
  validateCronClient,
  type Mode,
  type ScheduleConfig,
} from './cron-utils';

/**
 * Rich, mode-based schedule editor for the cron trigger. Instead of asking
 * users to write cron by hand, it offers friendly modes (every N minutes,
 * hourly, daily, weekly, monthly) plus an Advanced escape hatch for raw cron.
 *
 * It writes three keys into the node's `inputs`:
 *   - `cronExpression` — the standard 5-field cron the worker schedules on
 *   - `timezone`       — IANA timezone the schedule runs in
 *   - `schedule`       — opaque editor state so the UI round-trips on reopen
 *
 * The lifecycle service (API) only reads `cronExpression` + `timezone`.
 * The pure logic (buildCron / validateCronClient / coerceConfig …) lives in
 * `cron-utils.ts` so it can be unit-tested without rendering.
 */

const MODES: { key: Mode; label: string }[] = [
  { key: 'minutes', label: 'Minutes' },
  { key: 'hourly', label: 'Hourly' },
  { key: 'daily', label: 'Daily' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'monthly', label: 'Monthly' },
  { key: 'advanced', label: 'Advanced' },
];

const EVERY_MINUTES = [1, 2, 3, 5, 10, 15, 20, 30];
const EVERY_HOURS = [1, 2, 3, 4, 6, 8, 12];

interface CronEditorProps {
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}

export function CronEditor({ value, onChange }: CronEditorProps) {
  const [cfg, setCfg] = useState<ScheduleConfig>(() => coerceConfig(value));

  // Recompute the cron expression + summary whenever the config changes, and
  // push it up into the node inputs. Advanced mode uses the raw string verbatim.
  const cron = useMemo(() => buildCron(cfg), [cfg]);
  const rawError = cfg.mode === 'advanced' ? validateCronClient(cfg.raw) : null;

  useEffect(() => {
    const nextTz = tz(value);
    // Only write when something actually changed, so merely opening the editor
    // on an already-configured node doesn't trip the page's autosave.
    const unchanged =
      value.cronExpression === cron &&
      value.timezone === nextTz &&
      JSON.stringify(value.schedule) === JSON.stringify(cfg);
    if (unchanged) return;
    onChange({ ...value, cronExpression: cron, timezone: nextTz, schedule: cfg });
  }, [cron, cfg]);

  function patch(next: Partial<ScheduleConfig>) {
    setCfg((c) => ({ ...c, ...next }));
  }

  const timezone = tz(value);

  return (
    <div className="space-y-4">
      {/* Mode selector */}
      <div>
        <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          How often
        </label>
        <div className="flex flex-wrap gap-1.5">
          {MODES.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => {
                patch({ mode: m.key });
              }}
              className={cn(
                'rounded-full px-3 py-1.5 text-xs font-medium transition-colors',
                cfg.mode === m.key
                  ? 'bg-primary text-primary-foreground'
                  : 'border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Per-mode controls */}
      <div className="rounded-lg border border-border bg-muted/30 px-3 py-3">
        {cfg.mode === 'minutes' ? (
          <Row label="Every">
            <Select
              value={String(cfg.everyMinutes)}
              onChange={(v) => {
                patch({ everyMinutes: Number(v) });
              }}
              options={EVERY_MINUTES.map((n) => ({ value: String(n), label: `${String(n)} min` }))}
            />
          </Row>
        ) : null}

        {cfg.mode === 'hourly' ? (
          <div className="space-y-2.5">
            <Row label="Every">
              <Select
                value={String(cfg.everyHours)}
                onChange={(v) => {
                  patch({ everyHours: Number(v) });
                }}
                options={EVERY_HOURS.map((n) => ({
                  value: String(n),
                  label: `${String(n)} hour${n === 1 ? '' : 's'}`,
                }))}
              />
            </Row>
            <Row label="At minute">
              <MinuteSelect
                value={cfg.minute}
                onChange={(minute) => {
                  patch({ minute });
                }}
              />
            </Row>
          </div>
        ) : null}

        {cfg.mode === 'daily' ? (
          <Row label="At">
            <TimeSelect
              hour={cfg.hour}
              minute={cfg.minute}
              onChange={(hour, minute) => {
                patch({ hour, minute });
              }}
            />
          </Row>
        ) : null}

        {cfg.mode === 'weekly' ? (
          <div className="space-y-2.5">
            <div>
              <span className="mb-1.5 block text-xs font-medium text-foreground">
                On these days
              </span>
              <div className="flex flex-wrap gap-1">
                {DOW_LABELS.map((d, i) => {
                  const on = cfg.weekdays.includes(i);
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => {
                        const set = new Set(cfg.weekdays);
                        if (set.has(i)) set.delete(i);
                        else set.add(i);
                        patch({ weekdays: [...set].sort((a, b) => a - b) });
                      }}
                      className={cn(
                        'h-8 w-10 rounded-md text-xs font-medium transition-colors',
                        on
                          ? 'bg-primary text-primary-foreground'
                          : 'border border-border bg-card text-muted-foreground hover:bg-secondary',
                      )}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
              {cfg.weekdays.length === 0 ? (
                <p className="mt-1 text-[11px] text-destructive">Pick at least one day.</p>
              ) : null}
            </div>
            <Row label="At">
              <TimeSelect
                hour={cfg.hour}
                minute={cfg.minute}
                onChange={(hour, minute) => {
                  patch({ hour, minute });
                }}
              />
            </Row>
          </div>
        ) : null}

        {cfg.mode === 'monthly' ? (
          <div className="space-y-2.5">
            <Row label="On day">
              <Select
                value={String(cfg.monthDay)}
                onChange={(v) => {
                  patch({ monthDay: Number(v) });
                }}
                options={Array.from({ length: 31 }, (_, i) => ({
                  value: String(i + 1),
                  label: ordinal(i + 1),
                }))}
              />
            </Row>
            <Row label="At">
              <TimeSelect
                hour={cfg.hour}
                minute={cfg.minute}
                onChange={(hour, minute) => {
                  patch({ hour, minute });
                }}
              />
            </Row>
            {cfg.monthDay > 28 ? (
              <p className="text-[11px] text-amber-600">
                Months without day {String(cfg.monthDay)} are skipped.
              </p>
            ) : null}
          </div>
        ) : null}

        {cfg.mode === 'advanced' ? (
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-foreground">Cron expression</span>
            <input
              type="text"
              value={cfg.raw}
              spellCheck={false}
              onChange={(e) => {
                patch({ raw: e.target.value });
              }}
              placeholder="e.g. 0 9 * * 1-5"
              className={cn(
                'block w-full rounded-md border bg-card px-2.5 py-1.5 font-mono text-sm shadow-sm focus:outline-none focus:ring-2',
                rawError
                  ? 'border-destructive focus:ring-destructive/30'
                  : 'border-border focus:border-ring focus:ring-ring/30',
              )}
            />
            {rawError ? (
              <p className="text-[11px] text-destructive">{rawError}</p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                Five fields: minute hour day-of-month month day-of-week.
              </p>
            )}
          </div>
        ) : null}
      </div>

      {/* Timezone */}
      <div>
        <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          Timezone
        </label>
        <Select
          value={timezone}
          onChange={(v) => {
            onChange({ ...value, cronExpression: cron, timezone: v, schedule: cfg });
          }}
          options={TIMEZONES.map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))}
        />
      </div>

      {/* Summary */}
      <div className="rounded-lg border border-primary/15 bg-accent px-3 py-2.5">
        <p className="text-xs font-medium text-accent-foreground">
          {describeSchedule(cfg, timezone)}
        </p>
        <p className="mt-1 font-mono text-[11px] text-muted-foreground">
          {rawError ? '—' : cron} <span className="not-italic">({timezone})</span>
        </p>
      </div>
    </div>
  );
}

// ─── Small inputs ─────────────────────────────────────────────────────────────

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-xs font-medium text-foreground">{label}</span>
      {children}
    </div>
  );
}

function Select({
  value,
  onChange,
  options,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
      className={cn(
        'block h-9 rounded-lg border border-input bg-card px-2.5 text-sm text-foreground shadow-soft transition-colors focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30',
        className,
      )}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function TimeSelect({
  hour,
  minute,
  onChange,
}: {
  hour: number;
  minute: number;
  onChange: (hour: number, minute: number) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Select
        value={String(hour)}
        onChange={(v) => {
          onChange(Number(v), minute);
        }}
        options={Array.from({ length: 24 }, (_, i) => ({ value: String(i), label: pad(i) }))}
      />
      <span className="text-sm text-muted-foreground">:</span>
      <MinuteSelect
        value={minute}
        onChange={(m) => {
          onChange(hour, m);
        }}
      />
    </div>
  );
}

function MinuteSelect({ value, onChange }: { value: number; onChange: (m: number) => void }) {
  return (
    <Select
      value={String(value)}
      onChange={(v) => {
        onChange(Number(v));
      }}
      options={Array.from({ length: 12 }, (_, i) => ({ value: String(i * 5), label: pad(i * 5) }))}
    />
  );
}
