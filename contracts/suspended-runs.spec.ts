import { describe, it } from 'vitest';

// SUSPENDED RUNS — ctx.sleep / ctx.waitFor release the worker.
describe.skip('suspended-runs — workers do not hold during sleeps or waits', () => {
  it('ctx.sleep(2h) releases the worker within 100ms', () => {});
  it('ctx.waitFor resumes exactly once even if event is delivered twice', () => {});
});
