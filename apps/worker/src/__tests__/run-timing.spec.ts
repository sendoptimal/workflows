import { describe, expect, it } from 'vitest';
import {
  resolveRunTiming,
  checkRunTimingInvariant,
  DEFAULT_RUN_DEADLINE_MS,
  DEFAULT_RUN_STUCK_MS,
} from '../lib/run-timing.js';

describe('resolveRunTiming', () => {
  it('uses defaults when env is unset', () => {
    const t = resolveRunTiming({});
    expect(t.runDeadlineMs).toBe(DEFAULT_RUN_DEADLINE_MS);
    expect(t.stuckAfterMs).toBe(DEFAULT_RUN_STUCK_MS);
  });

  it('reads overrides from env', () => {
    const t = resolveRunTiming({ NCB_RUN_DEADLINE_MS: '1000', NCB_RUN_STUCK_MS: '2000' });
    expect(t.runDeadlineMs).toBe(1000);
    expect(t.stuckAfterMs).toBe(2000);
  });
});

describe('checkRunTimingInvariant', () => {
  it('passes when deadline < stuck (the default relationship)', () => {
    expect(checkRunTimingInvariant(resolveRunTiming({}))).toBeNull();
  });

  it('warns when deadline >= stuck', () => {
    const t = resolveRunTiming({ NCB_RUN_DEADLINE_MS: '40', NCB_RUN_STUCK_MS: '30' });
    expect(checkRunTimingInvariant(t)).toMatch(/must be </);
  });

  it('warns when deadline equals stuck', () => {
    const t = resolveRunTiming({ NCB_RUN_DEADLINE_MS: '30', NCB_RUN_STUCK_MS: '30' });
    expect(checkRunTimingInvariant(t)).not.toBeNull();
  });
});
