import { describe, it } from 'vitest';

// STEP MEMOIZATION ON REPLAY — successful side-effect units are not re-invoked
// unless explicitly opted in via replayMode: 're-execute'.
describe.skip('replay — side-effect units reuse prior outputs by default', () => {
  it('replay does not re-invoke a successful send-email step', () => {});
  it('replayMode "re-execute" on a specific step re-runs only that step', () => {});
});
