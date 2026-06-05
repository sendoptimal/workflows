import { describe, it } from 'vitest';

// IDEMPOTENCY — no double side-effects on retry or duplicate ingress.
describe.skip('idempotency — same key never produces two side-effects', () => {
  it('ctx.idempotencyKey deduplicates external API calls on retry', () => {});
  it('webhook ingress with same Idempotency-Key header creates one run', () => {});
});
