import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';

/**
 * Cron schedule trigger — provider-agnostic. Fires the flow on a recurring
 * wall-clock schedule. The definition itself is purely declarative: the actual
 * cron expression + IANA timezone are configured per flow in the builder
 * (stored on the `Trigger` row), and BullMQ's `JobScheduler` does the
 * scheduling. See `schedule-lifecycle.ts` (API) and `syncSchedulers` (worker).
 *
 * The builder renders a rich, mode-based editor (interval / daily / weekly /
 * monthly / advanced cron) that writes `{ cronExpression, timezone }` into the
 * node's `inputs` — which is what the lifecycle service reads at publish time.
 */
export const cron = defineTrigger({
  key: 'cron',
  displayName: 'On a schedule',
  type: 'schedule',
  setupEventLabel: 'Trigger',
  description: 'Run this flow automatically on a recurring schedule.',
  sampleSchema: z.object({
    firedAt: z.string().describe('ISO 8601 timestamp when the schedule fired'),
    timezone: z.string().describe('IANA timezone the schedule ran in'),
    cron: z.string().describe('The cron expression that fired'),
  }),
});
