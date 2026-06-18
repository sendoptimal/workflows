import { describe, it, expect } from 'vitest';
import { validateCron, validateTimezone, readScheduleConfig } from '../schedule-lifecycle.js';
import type { FlowNode } from '@ncb/engine';

describe('validateCron', () => {
  it('accepts common 5-field expressions', () => {
    for (const expr of [
      '*/5 * * * *',
      '0 9 * * *',
      '0 9 * * 1-5',
      '30 8 1 * *',
      '0 0 * * 0',
      '15 */2 * * *',
      '0 9 * * MON-FRI',
      '0 0 1 JAN *',
      '0 9 * * 1,3,5',
    ]) {
      expect(validateCron(expr), expr).toBeNull();
    }
  });

  it('rejects the wrong field count', () => {
    expect(validateCron('* * * *')).toMatch(/5 fields/);
    expect(validateCron('* * * * * *')).toMatch(/5 fields/);
    expect(validateCron('')).toMatch(/empty/i);
  });

  it('rejects out-of-range values per field', () => {
    expect(validateCron('60 * * * *')).toMatch(/minute/);
    expect(validateCron('* 24 * * *')).toMatch(/hour/);
    expect(validateCron('* * 32 * *')).toMatch(/day-of-month/);
    expect(validateCron('* * * 13 *')).toMatch(/month/);
    expect(validateCron('* * * * 8')).toMatch(/day-of-week/);
  });

  it('rejects malformed steps and ranges', () => {
    expect(validateCron('*/0 * * * *')).toMatch(/step/);
    expect(validateCron('1-2-3 * * * *')).toMatch(/range/);
    expect(validateCron('abc * * * *')).toMatch(/minute/);
  });

  it('accepts ranges-with-steps and mixed lists', () => {
    for (const expr of [
      '0-30/5 * * * *',
      '0 0-23/3 * * *',
      '0 9,12,17 * * 1-5',
      '0 9 1,15 * *',
      '0 9 * * sun',
      '0 9 * JAN-MAR *',
    ]) {
      expect(validateCron(expr), expr).toBeNull();
    }
  });

  it('rejects empty list entries, negatives, and unknown names', () => {
    expect(validateCron('0 9 * * 1-')).toMatch(/day-of-week/);
    expect(validateCron('0,, 9 * * *')).toMatch(/minute/);
    expect(validateCron('-1 * * * *')).toMatch(/minute/);
    expect(validateCron('0 9 * FOO *')).toMatch(/month/);
    expect(validateCron('0 9 1//2 * *')).toMatch(/day-of-month/);
  });

  it('trims surrounding whitespace before validating', () => {
    expect(validateCron('   0 9 * * *   ')).toBeNull();
  });
});

describe('validateTimezone', () => {
  it('accepts valid IANA zones and empty (defaults upstream)', () => {
    for (const tz of ['UTC', 'America/New_York', 'Asia/Kolkata', 'Europe/London', '']) {
      expect(validateTimezone(tz), tz).toBeNull();
    }
  });

  it('rejects unknown zones', () => {
    expect(validateTimezone('Mars/Phobos')).toMatch(/Unknown timezone/);
    expect(validateTimezone('not-a-zone')).toMatch(/Unknown timezone/);
  });
});

describe('readScheduleConfig', () => {
  function node(inputs: Record<string, unknown>): FlowNode {
    return {
      id: 'n1',
      packKey: 'schedule',
      packVersion: '0.1.0',
      unitKey: 'cron',
      inputs,
    } as unknown as FlowNode;
  }

  it('reads cron + timezone, trimming whitespace', () => {
    expect(
      readScheduleConfig(node({ cronExpression: '  0 9 * * *  ', timezone: 'Europe/London' })),
    ).toEqual({
      cronExpression: '0 9 * * *',
      timezone: 'Europe/London',
    });
  });

  it('defaults timezone to UTC and cron to empty when missing', () => {
    expect(readScheduleConfig(node({}))).toEqual({ cronExpression: '', timezone: 'UTC' });
    expect(readScheduleConfig(undefined)).toEqual({ cronExpression: '', timezone: 'UTC' });
  });

  it('ignores non-string values and whitespace-only timezone', () => {
    expect(readScheduleConfig(node({ cronExpression: 42, timezone: 99 }))).toEqual({
      cronExpression: '',
      timezone: 'UTC',
    });
    expect(readScheduleConfig(node({ cronExpression: '0 9 * * *', timezone: '   ' }))).toEqual({
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
    });
  });
});
