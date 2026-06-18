/**
 * Pure schedule/cron helpers for the CronEditor. Kept JSX-free so they can be
 * unit-tested without a React/jsdom render and reused by the component.
 */

export type Mode = 'minutes' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'advanced';

export interface ScheduleConfig {
  mode: Mode;
  /** every-N-minutes */
  everyMinutes: number;
  /** every-N-hours */
  everyHours: number;
  /** time-of-day for daily/weekly/monthly + minute for hourly */
  hour: number;
  minute: number;
  /** weekly: cron day-of-week values 0=Sun … 6=Sat */
  weekdays: number[];
  /** monthly day-of-month 1–31 */
  monthDay: number;
  /** advanced raw cron */
  raw: string;
}

export const DEFAULT_CONFIG: ScheduleConfig = {
  mode: 'daily',
  everyMinutes: 15,
  everyHours: 1,
  hour: 9,
  minute: 0,
  weekdays: [1, 2, 3, 4, 5],
  monthDay: 1,
  raw: '0 9 * * *',
};

export const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${String(n)}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

export function tz(value: Record<string, unknown>): string {
  const t = value.timezone;
  if (typeof t === 'string' && t.trim()) return t;
  // Default to the browser's zone if it's one we offer, else UTC.
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (TIMEZONES.includes(local)) return local;
  } catch {
    /* ignore */
  }
  return 'UTC';
}

export function coerceConfig(value: Record<string, unknown>): ScheduleConfig {
  const s = value.schedule;
  if (s && typeof s === 'object') {
    return { ...DEFAULT_CONFIG, ...(s as Partial<ScheduleConfig>) };
  }
  // Reopening a flow whose cron wasn't authored here — drop into Advanced so the
  // existing expression is preserved verbatim and editable.
  if (typeof value.cronExpression === 'string' && value.cronExpression.trim()) {
    return { ...DEFAULT_CONFIG, mode: 'advanced', raw: value.cronExpression.trim() };
  }
  return DEFAULT_CONFIG;
}

/** Build a standard 5-field cron from the editor config. */
export function buildCron(cfg: ScheduleConfig): string {
  switch (cfg.mode) {
    case 'minutes':
      return `*/${String(cfg.everyMinutes)} * * * *`;
    case 'hourly':
      return `${String(cfg.minute)} */${String(cfg.everyHours)} * * *`;
    case 'daily':
      return `${String(cfg.minute)} ${String(cfg.hour)} * * *`;
    case 'weekly': {
      const days =
        cfg.weekdays.length > 0 ? [...cfg.weekdays].sort((a, b) => a - b).join(',') : '*';
      return `${String(cfg.minute)} ${String(cfg.hour)} * * ${days}`;
    }
    case 'monthly':
      return `${String(cfg.minute)} ${String(cfg.hour)} ${String(cfg.monthDay)} * *`;
    case 'advanced':
      return cfg.raw.trim();
  }
}

/** Friendly one-line description of the schedule. */
export function describeSchedule(cfg: ScheduleConfig, timezone: string): string {
  const at = `${pad(cfg.hour)}:${pad(cfg.minute)}`;
  switch (cfg.mode) {
    case 'minutes':
      return `Runs every ${String(cfg.everyMinutes)} minute${cfg.everyMinutes === 1 ? '' : 's'}.`;
    case 'hourly':
      return `Runs every ${String(cfg.everyHours)} hour${cfg.everyHours === 1 ? '' : 's'} at minute ${pad(cfg.minute)}.`;
    case 'daily':
      return `Runs every day at ${at} (${timezone}).`;
    case 'weekly': {
      if (cfg.weekdays.length === 0) return 'Pick at least one day.';
      const named = [...cfg.weekdays]
        .sort((a, b) => a - b)
        .map((d) => DOW_LABELS[d])
        .join(', ');
      return `Runs every ${named} at ${at} (${timezone}).`;
    }
    case 'monthly':
      return `Runs on the ${ordinal(cfg.monthDay)} of each month at ${at} (${timezone}).`;
    case 'advanced':
      return 'Runs on the custom cron schedule below.';
  }
}

/** Lightweight client mirror of the API's cron validator (errors only). */
export function validateCronClient(expr: string): string | null {
  const trimmed = expr.trim();
  if (!trimmed) return 'Enter a cron expression.';
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return `Expected 5 fields, got ${String(parts.length)}.`;
  }
  const ranges: [number, number][] = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7],
  ];
  const names = /^[a-zA-Z]+$/;
  for (let i = 0; i < 5; i++) {
    const field = parts[i]!;
    const [lo, hi] = ranges[i]!;
    for (const part of field.split(',')) {
      if (part === '') return 'Empty value in a field.';
      const [range, step, ...extra] = part.split('/');
      if (extra.length > 0) return `Too many "/" in "${part}".`;
      if (step !== undefined && (!/^\d+$/.test(step) || Number(step) === 0)) {
        return `Step must be a positive number in "${part}".`;
      }
      if (range === '*' || range === undefined) continue;
      for (const b of range.split('-')) {
        if (names.test(b)) continue; // month / day names — accepted
        if (!/^\d+$/.test(b)) return `"${b}" is not a number.`;
        const n = Number(b);
        if (n < lo || n > hi) {
          return `"${b}" is out of range ${String(lo)}–${String(hi)}.`;
        }
      }
    }
  }
  return null;
}

/**
 * Curated timezone list. Uses the full IANA set when the runtime exposes it
 * (modern browsers), falling back to a common subset.
 */
export const TIMEZONES: string[] = buildTimezones();

function buildTimezones(): string[] {
  try {
    const supported = (
      Intl as unknown as { supportedValuesOf?: (k: string) => string[] }
    ).supportedValuesOf?.('timeZone');
    if (Array.isArray(supported) && supported.length > 0) {
      return supported.includes('UTC') ? supported : ['UTC', ...supported];
    }
  } catch {
    /* ignore */
  }
  return [
    'UTC',
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'America/Sao_Paulo',
    'Europe/London',
    'Europe/Paris',
    'Europe/Berlin',
    'Europe/Moscow',
    'Asia/Dubai',
    'Asia/Kolkata',
    'Asia/Singapore',
    'Asia/Shanghai',
    'Asia/Tokyo',
    'Australia/Sydney',
  ];
}
