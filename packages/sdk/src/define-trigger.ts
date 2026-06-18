import type { z } from 'zod';
import {
  TRIGGER_BRAND,
  type PollingTriggerDefinition,
  type PollContext,
  type PollResult,
  type TriggerDefinition,
  type WebhookTriggerDefinition,
  type ScheduleTriggerDefinition,
  type ManualTriggerDefinition,
} from './types.js';
import { assertValidKey } from './validate.js';

interface BaseInput<S extends z.ZodTypeAny> {
  key: string;
  displayName: string;
  description?: string;
  /** Relative path (e.g. '/icons/sheets.svg') or absolute URL to a trigger icon. */
  iconUrl?: string;
  sampleSchema: S;
  setupEventLabel?: string;
}

export type DefineTriggerInput<S extends z.ZodTypeAny, C = unknown> =
  | (BaseInput<S> & {
      type: 'webhook';
      inputs?: z.ZodTypeAny;
      loadOptions?: Record<string, import('./types.js').LoadOptionsFn<C>>;
      manageScopes?: readonly string[];
      register?: WebhookTriggerDefinition<S, C>['register'];
      unregister?: WebhookTriggerDefinition<S, C>['unregister'];
      verify?: WebhookTriggerDefinition<S, C>['verify'];
      fetchSamples?: WebhookTriggerDefinition<S, C>['fetchSamples'];
      filter?: WebhookTriggerDefinition<S, C>['filter'];
      dedupeKey?: WebhookTriggerDefinition<S, C>['dedupeKey'];
      webhookScope?: WebhookTriggerDefinition<S, C>['webhookScope'];
      webhookEvent?: WebhookTriggerDefinition<S, C>['webhookEvent'];
      syncWebhookEndpoint?: WebhookTriggerDefinition<S, C>['syncWebhookEndpoint'];
    })
  | (BaseInput<S> & { type: 'schedule' })
  | (BaseInput<S> & { type: 'manual' })
  | (BaseInput<S> & {
      type: 'polling';
      inputs?: z.ZodTypeAny;
      loadOptions?: Record<string, import('./types.js').LoadOptionsFn<C>>;
      dedupeKey: (sample: z.infer<S>) => string;
      poll: (ctx: PollContext<C>) => Promise<PollResult<z.infer<S>>>;
      fetchSamples?: PollingTriggerDefinition<S, C>['fetchSamples'];
    });

export function defineTrigger<S extends z.ZodTypeAny, C = unknown>(
  def: DefineTriggerInput<S, C>,
): TriggerDefinition<S> {
  assertValidKey('trigger', def.key);
  switch (def.type) {
    case 'webhook':
      return {
        [TRIGGER_BRAND]: true,
        key: def.key,
        displayName: def.displayName,
        ...(def.description ? { description: def.description } : {}),
        ...(def.iconUrl ? { iconUrl: def.iconUrl } : {}),
        ...(def.setupEventLabel ? { setupEventLabel: def.setupEventLabel } : {}),
        sampleSchema: def.sampleSchema,
        type: 'webhook',
        ...(def.inputs ? { inputs: def.inputs } : {}),
        ...(def.loadOptions
          ? { loadOptions: def.loadOptions as Record<string, import('./types.js').LoadOptionsFn> }
          : {}),
        ...(def.manageScopes ? { manageScopes: def.manageScopes } : {}),
        ...(def.register
          ? { register: def.register as WebhookTriggerDefinition<S>['register'] }
          : {}),
        ...(def.unregister
          ? { unregister: def.unregister as WebhookTriggerDefinition<S>['unregister'] }
          : {}),
        ...(def.verify ? { verify: def.verify } : {}),
        ...(def.fetchSamples
          ? { fetchSamples: def.fetchSamples as WebhookTriggerDefinition<S>['fetchSamples'] }
          : {}),
        ...(def.filter ? { filter: def.filter } : {}),
        ...(def.dedupeKey ? { dedupeKey: def.dedupeKey } : {}),
        ...(def.webhookScope ? { webhookScope: def.webhookScope } : {}),
        ...(def.webhookEvent ? { webhookEvent: def.webhookEvent } : {}),
        ...(def.syncWebhookEndpoint
          ? {
              syncWebhookEndpoint:
                def.syncWebhookEndpoint as WebhookTriggerDefinition<S>['syncWebhookEndpoint'],
            }
          : {}),
      } satisfies WebhookTriggerDefinition<S>;
    case 'schedule':
      return {
        [TRIGGER_BRAND]: true,
        key: def.key,
        displayName: def.displayName,
        ...(def.description ? { description: def.description } : {}),
        ...(def.iconUrl ? { iconUrl: def.iconUrl } : {}),
        ...(def.setupEventLabel ? { setupEventLabel: def.setupEventLabel } : {}),
        sampleSchema: def.sampleSchema,
        type: 'schedule',
      } satisfies ScheduleTriggerDefinition<S>;
    case 'manual':
      return {
        [TRIGGER_BRAND]: true,
        key: def.key,
        displayName: def.displayName,
        ...(def.description ? { description: def.description } : {}),
        ...(def.iconUrl ? { iconUrl: def.iconUrl } : {}),
        ...(def.setupEventLabel ? { setupEventLabel: def.setupEventLabel } : {}),
        sampleSchema: def.sampleSchema,
        type: 'manual',
      } satisfies ManualTriggerDefinition<S>;
    case 'polling':
      return {
        [TRIGGER_BRAND]: true,
        key: def.key,
        displayName: def.displayName,
        ...(def.description ? { description: def.description } : {}),
        ...(def.iconUrl ? { iconUrl: def.iconUrl } : {}),
        ...(def.setupEventLabel ? { setupEventLabel: def.setupEventLabel } : {}),
        sampleSchema: def.sampleSchema,
        type: 'polling',
        ...(def.inputs ? { inputs: def.inputs } : {}),
        ...(def.loadOptions
          ? { loadOptions: def.loadOptions as Record<string, import('./types.js').LoadOptionsFn> }
          : {}),
        dedupeKey: def.dedupeKey,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        poll: def.poll as unknown as PollingTriggerDefinition<S, any>['poll'],
        ...(def.fetchSamples
          ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
            { fetchSamples: def.fetchSamples as PollingTriggerDefinition<S, any>['fetchSamples'] }
          : {}),
      } satisfies PollingTriggerDefinition<S>;
  }
}
