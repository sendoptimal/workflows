import type { z } from 'zod';
import type { RunContext } from './ctx/types.js';
import type { SafeFetch } from './ctx/fetch.js';
import type { OAuth2ProviderDefinition } from './oauth.js';
import type { AuthSchemeDefinition } from './auth-scheme.js';

export const UNIT_CATEGORIES = [
  'trigger',
  'communication',
  'ai',
  'data',
  'control',
  'utility',
  'developer',
] as const;
export type UnitCategory = (typeof UNIT_CATEGORIES)[number];

/** Reference to a connection type a unit requires. Resolved by the engine before run(). */
export interface UnitAuthRef {
  /** Pack-local connection key, e.g. 'oauth2' or 'apiKey'. */
  type: string;
  required?: boolean;
}

/** Whether replays should reuse a prior successful output or re-execute the step. */
export type ReplayMode = 'reuse' | 're-execute';

/** Brand symbols let the registry cheaply detect SDK-produced objects. */
export const UNIT_BRAND: unique symbol = Symbol.for('ncb.sdk.unit');
export const VERSIONED_UNIT_BRAND: unique symbol = Symbol.for('ncb.sdk.versionedUnit');
export const TRIGGER_BRAND: unique symbol = Symbol.for('ncb.sdk.trigger');
export const PACK_BRAND: unique symbol = Symbol.for('ncb.sdk.pack');

/** One choice in a dynamic dropdown. */
export interface OptionItem {
  label: string;
  value: string | number | boolean;
}

/**
 * Context for a field's `loadOptions` — lets a unit fetch the choices for a
 * dynamic dropdown live from the provider (e.g. "pick a pipeline"). The pack
 * owns the API call; the platform supplies the decrypted connection + fetch.
 */
export interface LoadOptionsContext<C = unknown> {
  /** Decrypted connection credential (same shape the unit's ctx.connection sees). */
  connection: C;
  /** Authenticated SafeFetch (same egress contract as units). */
  fetch: SafeFetch;
  /** Current values of the node's other input fields — for dependent dropdowns. */
  dependsOn: Record<string, unknown>;
}

export type LoadOptionsFn<C = unknown> = (ctx: LoadOptionsContext<C>) => Promise<OptionItem[]>;

/**
 * Default execution policy a unit declares for *its own* step. The unit owns
 * how its step should behave on transient failure — the engine never hardcodes
 * per-unit retry behavior. A flow author can still override this per node; the
 * engine resolves `node.retry` → this unit default → a platform default of 1.
 *
 * Declare retries only for idempotent operations (a GET, a lookup). Leave it
 * off for anything that mutates state without an idempotency key.
 */
export interface UnitRetryPolicy {
  /** Total attempts including the first (1 = no retry). 1–10. */
  maxAttempts: number;
  /** Fixed delay between attempts, in ms. Default 0. */
  backoffMs?: number;
}

export interface UnitDefinition<
  I extends z.ZodTypeAny = z.ZodTypeAny,
  O extends z.ZodTypeAny = z.ZodTypeAny,
  C = undefined,
> {
  readonly [UNIT_BRAND]: true;
  key: string;
  displayName: string;
  description?: string;
  /** Relative path (e.g. '/icons/gmail.svg') or absolute URL to a unit icon. */
  iconUrl?: string;
  category: UnitCategory;
  version: number | readonly number[];
  defaultVersion?: number;
  inputs: I;
  outputs: O;
  auth?: UnitAuthRef;
  replayMode?: ReplayMode;
  /** Default retry policy for this unit's step (flow author can override). */
  retry?: UnitRetryPolicy;
  /** Per-field dynamic dropdown loaders, keyed by top-level input field name. */
  loadOptions?: Record<string, LoadOptionsFn<C>>;
  run: (ctx: RunContext<z.infer<I>, C>) => Promise<z.infer<O>>;
}

export interface VersionedUnitDefinition<C = undefined> {
  readonly [VERSIONED_UNIT_BRAND]: true;
  key: string;
  displayName: string;
  description?: string;
  /** Relative path (e.g. '/icons/gmail.svg') or absolute URL to a unit icon. */
  iconUrl?: string;
  category: UnitCategory;
  defaultVersion: number;
  /** Map of version → per-version definition (schemas + run). */
  versions: Record<number, VersionImpl<C>>;
}

export interface VersionImpl<C = undefined> {
  inputs: z.ZodTypeAny;
  outputs: z.ZodTypeAny;
  auth?: UnitAuthRef;
  replayMode?: ReplayMode;
  /** Default retry policy for this unit version's step (flow author can override). */
  retry?: UnitRetryPolicy;
  loadOptions?: Record<string, LoadOptionsFn<C>>;
  run: (ctx: RunContext<unknown, C>) => Promise<unknown>;
}

export type TriggerType = 'webhook' | 'schedule' | 'manual' | 'polling';

export interface TriggerDefinitionBase<S extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly [TRIGGER_BRAND]: true;
  key: string;
  displayName: string;
  /** Short description shown below the trigger name in the event picker. */
  description?: string;
  /** Relative path (e.g. '/icons/calendly.svg') or absolute URL to a trigger icon. */
  iconUrl?: string;
  /** Schema of one captured sample payload — drives the data picker. */
  sampleSchema: S;
  /** Optional configurable inputs for this trigger (e.g. "which event type to watch"). */
  inputs?: z.ZodTypeAny;
  /** Per-field dynamic dropdown loaders, keyed by input field name (same contract as units). */
  loadOptions?: Record<string, LoadOptionsFn>;
  /**
   * What the platform calls the event selection in the Setup step.
   * Defaults to "Trigger event" if omitted.
   * Example: Calendly → "Trigger event", Stripe → "Event type", Slack → "Event"
   */
  setupEventLabel?: string;
}

/**
 * Context handed to a webhook trigger's `register`/`unregister` — everything a
 * pack needs to create or tear down its subscription with the provider. The
 * platform supplies the connection + callback URL; the PACK owns the provider's
 * subscription API. The engine/worker know nothing provider-specific.
 */
export interface WebhookLifecycleContext<C = unknown> {
  /** Decrypted connection credential (same shape the unit's ctx.connection sees). */
  connection: C;
  /** Non-secret connection metadata (e.g. discovered org/user URIs). */
  connectionMeta: Record<string, unknown>;
  /** Public URL the provider must POST events to: `https://…/hooks/<publicId>`. */
  callbackUrl: string;
  /** The trigger's unguessable 256-bit public id. */
  publicId: string;
  /** Authenticated SafeFetch (same egress contract as units). */
  fetch: SafeFetch;
  /** Configured trigger inputs from the flow node (e.g. { event_type_uri: '...' }). */
  nodeInputs: Record<string, unknown>;
}

/** What `register()` returns — persisted by the platform so it can later delete + verify. */
export interface WebhookRegistration {
  /** Provider's subscription id. REQUIRED — this is the handle for deletion. */
  externalId: string;
  /** Optional full provider resource URI, if its delete endpoint needs it. */
  externalUri?: string;
  /** Provider signing key to persist (encrypted) and replay into `verify()`. */
  signingKey?: string;
}

/** Context for `fetchSamples()` — pull recent real records for "Test". */
export interface TriggerSampleContext<C = unknown> {
  /** Decrypted connection credential. */
  connection: C;
  /** Authenticated SafeFetch. */
  fetch: SafeFetch;
  /** Configured trigger inputs from the flow node. */
  nodeInputs: Record<string, unknown>;
}

/** Context for `verify()` — the pack checks the inbound payload's authenticity. */
export interface WebhookVerifyContext {
  /** Raw request bytes (exactly as received — required for HMAC over the body). */
  rawBody: Uint8Array;
  /** Lower-cased inbound headers. */
  headers: Record<string, string | undefined>;
  /** Signing key captured at register time; `null` if the trigger stored none. */
  signingKey: string | null;
}

export interface WebhookTriggerDefinition<
  S extends z.ZodTypeAny = z.ZodTypeAny,
  C = unknown,
> extends TriggerDefinitionBase<S> {
  type: 'webhook';
  /**
   * OAuth scopes required to MANAGE subscriptions (create/delete). The pack's
   * OAuth provider must request these at connect time so the token can register.
   */
  manageScopes?: readonly string[];
  /**
   * Create the provider subscription pointing at `ctx.callbackUrl`. Returns the
   * provider's id + signing key for the platform to persist. Omit for providers
   * where the user pastes the URL manually.
   */
  register?: (ctx: WebhookLifecycleContext<C>) => Promise<WebhookRegistration>;
  /** Delete the provider subscription. Receives what `register()` persisted. */
  unregister?: (
    ctx: WebhookLifecycleContext<C> & { externalId: string; externalUri: string | null },
  ) => Promise<void>;
  /**
   * Verify an inbound payload is authentic (signature check). Omit to accept
   * based on the unguessable URL alone. Returning false rejects the delivery.
   */
  verify?: (ctx: WebhookVerifyContext) => boolean | Promise<boolean>;
  /**
   * Pull RECENT real records from the provider (most-recent first), shaped like
   * the webhook payload, so "Test" uses live data (Zapier-style) instead of a
   * synthetic sample. Omit to fall back to the schema-derived placeholder.
   */
  fetchSamples?: (ctx: TriggerSampleContext<C>) => Promise<unknown[]>;
  /**
   * Optional runtime filter called after signature verification. Return `false`
   * to silently drop events that don't match the trigger's configured inputs
   * (e.g. the user selected a specific Calendly event type). The platform
   * responds 200 so the provider doesn't retry.
   */
  filter?: (ctx: {
    payload: unknown;
    nodeInputs: Record<string, unknown>;
  }) => boolean | Promise<boolean>;
  /**
   * Derive a stable idempotency key from the inbound payload body for providers
   * that identify duplicates inside the body rather than via an `Idempotency-Key`
   * header (e.g. Stripe's `event.id`). The platform uses this only when no
   * `Idempotency-Key` header is present, so at-least-once redeliveries map to a
   * single run. Return `null`/`undefined` to skip body-based dedupe.
   */
  dedupeKey?: (payload: unknown) => string | null | undefined;
  /**
   * Webhook delivery model:
   *   - 'isolated' (default): one provider endpoint PER trigger (uses `register`/
   *     `unregister`). Each flow+event gets its own `/hooks/<publicId>`.
   *   - 'connection': ONE provider endpoint per (connection, env), subscribed to
   *     the union of events across all of that connection's triggers. The
   *     platform fans inbound deliveries out to every matching trigger by event
   *     type. Use for providers that deliver many event types to a single
   *     account-level endpoint (e.g. Stripe). Requires `webhookEvent`,
   *     `syncWebhookEndpoint`, and a `filter()` that routes by event type.
   */
  webhookScope?: 'isolated' | 'connection';
  /**
   * For `webhookScope: 'connection'`: the provider event name this trigger
   * listens to (e.g. 'invoice.paid'). The platform unions these across a
   * connection's triggers to build the endpoint's subscribed-event set.
   */
  webhookEvent?: string;
  /**
   * For `webhookScope: 'connection'`: create-or-update ONE provider endpoint
   * subscribed to exactly `events`. Called whenever the union changes. On first
   * create return `signingKey`; on update return the same `externalId` and omit
   * `signingKey` to keep the stored secret. `unregister` deletes the endpoint.
   */
  syncWebhookEndpoint?: (
    ctx: WebhookLifecycleContext<C> & {
      events: string[];
      existing?: { externalId: string; externalUri: string | null };
    },
  ) => Promise<WebhookRegistration>;
}

export interface ScheduleTriggerDefinition<
  S extends z.ZodTypeAny = z.ZodTypeAny,
> extends TriggerDefinitionBase<S> {
  type: 'schedule';
}

export interface ManualTriggerDefinition<
  S extends z.ZodTypeAny = z.ZodTypeAny,
> extends TriggerDefinitionBase<S> {
  type: 'manual';
}

/**
 * Context passed to a polling trigger's `poll()` function.
 * The poller worker builds this from the decrypted connection + last cursor.
 */
export interface PollContext<C = unknown> {
  /** Decrypted connection credential (same shape as unit ctx.connection). */
  connection: C;
  /**
   * Opaque cursor from the last successful poll; `null` on the very first run.
   * Packs interpret this (e.g. ISO timestamp, page token, sequential id).
   */
  cursor: string | null;
  /** Authenticated HTTP client — same SafeFetch as units use. */
  fetch: SafeFetch;
  /** Configured trigger inputs from the flow node. */
  nodeInputs: Record<string, unknown>;
}

export interface PollResult<T> {
  /** New items since the last cursor — each triggers one flow run. */
  items: T[];
  /**
   * New cursor to persist after this poll.
   * Pass `null` to leave the previous cursor unchanged.
   */
  nextCursor: string | null;
}

export interface PollingTriggerDefinition<
  S extends z.ZodTypeAny = z.ZodTypeAny,
  C = unknown,
> extends TriggerDefinitionBase<S> {
  type: 'polling';
  /** Extracts a stable dedupe id from a sample so we don't fire twice. */
  dedupeKey: (sample: z.infer<S>) => string;
  /**
   * Called by the poller worker on each interval tick.
   * Fetches new items from the external API since the last cursor.
   */
  poll: (ctx: PollContext<C>) => Promise<PollResult<z.infer<S>>>;
  /**
   * Optional: pull recent REAL records for the builder's "Test" step, so the
   * data picker shows actual data instead of a synthetic sample. Should return
   * items in the same shape `poll()` emits. Falls back to the sample schema.
   */
  fetchSamples?: (ctx: TriggerSampleContext<C>) => Promise<unknown[]>;
}

export type TriggerDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> =
  | WebhookTriggerDefinition<S>
  | ScheduleTriggerDefinition<S>
  | ManualTriggerDefinition<S>
  | PollingTriggerDefinition<S>;

export type AnyUnitDefinition = UnitDefinition | VersionedUnitDefinition;

export interface UnitPackDefinition {
  readonly [PACK_BRAND]: true;
  key: string;
  displayName: string;
  /** Semver string. Packs are versioned independently via Changesets. */
  version: string;
  /** Relative path or absolute URL to the pack's logo/icon. */
  iconUrl?: string;
  units: readonly AnyUnitDefinition[];
  triggers?: readonly TriggerDefinition[];
  /** OAuth2 provider metadata consumed by the connection broker. */
  oauthProviders?: readonly OAuth2ProviderDefinition[];
  /** Non-OAuth credential schemes (API key, basic, etc.) units in this pack accept. */
  authSchemes?: readonly AuthSchemeDefinition[];
}

export function isUnitDefinition(x: unknown): x is UnitDefinition {
  return typeof x === 'object' && x !== null && UNIT_BRAND in x;
}
export function isVersionedUnitDefinition(x: unknown): x is VersionedUnitDefinition {
  return typeof x === 'object' && x !== null && VERSIONED_UNIT_BRAND in x;
}
export function isTriggerDefinition(x: unknown): x is TriggerDefinition {
  return typeof x === 'object' && x !== null && TRIGGER_BRAND in x;
}
export function isUnitPackDefinition(x: unknown): x is UnitPackDefinition {
  return typeof x === 'object' && x !== null && PACK_BRAND in x;
}
