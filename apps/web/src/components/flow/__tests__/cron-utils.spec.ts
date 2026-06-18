import { describe, it, expect } from 'vitest';
import {
  buildCron,
  coerceConfig,
  validateCronClient,
  DEFAULT_CONFIG,
  type ScheduleConfig,
} from '../cron-utils';

function cfg(over: Partial<ScheduleConfig>): ScheduleConfig {
  return { ...DEFAULT_CONFIG, ...over };
}

describe('buildCron', () => {
  it('minutes → */N', () => {
    expect(buildCron(cfg({ mode: 'minutes', everyMinutes: 5 }))).toBe('*/5 * * * *');
    expect(buildCron(cfg({ mode: 'minutes', everyMinutes: 1 }))).toBe('*/1 * * * *');
  });

  it('hourly → minute */N', () => {
    expect(buildCron(cfg({ mode: 'hourly', everyHours: 2, minute: 30 }))).toBe('30 */2 * * *');
  });

  it('daily → minute hour * * *', () => {
    expect(buildCron(cfg({ mode: 'daily', hour: 9, minute: 0 }))).toBe('0 9 * * *');
    expect(buildCron(cfg({ mode: 'daily', hour: 23, minute: 45 }))).toBe('45 23 * * *');
  });

  it('weekly → sorted day-of-week list', () => {
    expect(buildCron(cfg({ mode: 'weekly', hour: 9, minute: 0, weekdays: [5, 1, 3] }))).toBe(
      '0 9 * * 1,3,5',
    );
  });

  it('weekly with no days selected falls back to every day (*)', () => {
    expect(buildCron(cfg({ mode: 'weekly', hour: 8, minute: 0, weekdays: [] }))).toBe('0 8 * * *');
  });

  it('monthly → minute hour day * *', () => {
    expect(buildCron(cfg({ mode: 'monthly', hour: 6, minute: 15, monthDay: 1 }))).toBe(
      '15 6 1 * *',
    );
  });

  it('advanced → trimmed raw expression', () => {
    expect(buildCron(cfg({ mode: 'advanced', raw: '  0 0 * * 0  ' }))).toBe('0 0 * * 0');
  });
});

describe('validateCronClient', () => {
  it('accepts well-formed expressions (incl. names)', () => {
    for (const e of ['*/5 * * * *', '0 9 * * 1-5', '15 */2 * * *', '0 9 * * MON', '0 0 1 JAN *']) {
      expect(validateCronClient(e), e).toBeNull();
    }
  });

  it('rejects bad field counts, ranges, and steps', () => {
    expect(validateCronClient('')).toMatch(/Enter/);
    expect(validateCronClient('* * * *')).toMatch(/5 fields/);
    expect(validateCronClient('*/0 * * * *')).toMatch(/Step/);
    expect(validateCronClient('99 * * * *')).toMatch(/out of range/);
    expect(validateCronClient('1//2 * * * *')).toMatch(/Too many/);
  });
});

describe('coerceConfig', () => {
  it('restores a previously saved editor config (merging defaults)', () => {
    const saved: Partial<ScheduleConfig> = { mode: 'weekly', weekdays: [1, 2], hour: 7 };
    const out = coerceConfig({ schedule: saved });
    expect(out.mode).toBe('weekly');
    expect(out.weekdays).toEqual([1, 2]);
    expect(out.hour).toBe(7);
    // Untouched fields fall back to defaults.
    expect(out.everyMinutes).toBe(DEFAULT_CONFIG.everyMinutes);
  });

  it('drops to advanced mode for a cron authored outside this editor', () => {
    const out = coerceConfig({ cronExpression: '0 0 * * 0' });
    expect(out.mode).toBe('advanced');
    expect(out.raw).toBe('0 0 * * 0');
  });

  it('returns the default config when nothing is set', () => {
    expect(coerceConfig({})).toEqual(DEFAULT_CONFIG);
  });
});
