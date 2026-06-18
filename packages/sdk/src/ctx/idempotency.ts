import { createHash } from 'node:crypto';

/**
 * Deterministic idempotency key derived from (runId, stepId, attempt).
 * Unit authors pass this to external APIs that support idempotency (Stripe, etc.)
 * so retries don't double-charge.
 */
export function computeIdempotencyKey(runId: string, stepId: string, attempt: number): string {
  return createHash('sha256')
    .update(`${runId}\u0000${stepId}\u0000${String(attempt)}`)
    .digest('hex');
}
