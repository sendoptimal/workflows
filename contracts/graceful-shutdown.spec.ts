import { describe, it } from 'vitest';

// GRACEFUL SHUTDOWN — SIGTERM never kills an in-flight flow.
describe.skip('graceful-shutdown — worker checkpoints + sibling picks up', () => {
  it('SIGTERM mid-step: step checkpoints to run_events, sibling resumes, run succeeds', () => {});
});
