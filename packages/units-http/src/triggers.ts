import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';

/**
 * Incoming Webhook trigger — fires when an external service POSTs to
 * the project's auto-generated webhook URL.
 */
export const incomingWebhook = defineTrigger({
  key: 'incoming_webhook',
  displayName: 'Incoming Webhook',
  type: 'webhook',
  sampleSchema: z.unknown(),
});
