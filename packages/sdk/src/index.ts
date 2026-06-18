/**
 * @ncb/sdk — public surface for unit authors.
 *
 * This package is the boundary between unit authors and the engine. It is
 * semver-strict: every change is gated by `contracts/sdk-compat.spec.ts`.
 *
 * What lives here:
 *   - `defineUnit`, `defineVersionedUnit`, `defineTrigger`, `defineUnitPack`
 *   - `RunContext` / `Logger` / `SafeFetch` types — engine implements, authors consume
 *   - Pure helpers shipped to authors: `pii`, `computeIdempotencyKey`,
 *     `verifyHmacSha256`, `verifyStripeSignature`, `verifyGithubSignature`
 *
 * What does NOT live here:
 *   - The engine, the sandbox, BullMQ, Prisma, any DB/queue dep.
 */

export { defineUnit, type DefineUnitInput } from './define-unit.js';
export { defineVersionedUnit, type DefineVersionedUnitInput } from './define-versioned-unit.js';
export { defineTrigger, type DefineTriggerInput } from './define-trigger.js';
export { defineUnitPack, type DefineUnitPackInput } from './define-pack.js';

export {
  UNIT_CATEGORIES,
  UNIT_BRAND,
  VERSIONED_UNIT_BRAND,
  TRIGGER_BRAND,
  PACK_BRAND,
  isUnitDefinition,
  isVersionedUnitDefinition,
  isTriggerDefinition,
  isUnitPackDefinition,
  type UnitCategory,
  type UnitAuthRef,
  type ReplayMode,
  type UnitDefinition,
  type VersionedUnitDefinition,
  type VersionImpl,
  type TriggerType,
  type TriggerDefinition,
  type WebhookTriggerDefinition,
  type WebhookLifecycleContext,
  type WebhookRegistration,
  type WebhookVerifyContext,
  type TriggerSampleContext,
  type ScheduleTriggerDefinition,
  type ManualTriggerDefinition,
  type PollingTriggerDefinition,
  type PollContext,
  type PollResult,
  type AnyUnitDefinition,
  type UnitPackDefinition,
  type OptionItem,
  type LoadOptionsContext,
  type LoadOptionsFn,
  type UnitRetryPolicy,
} from './types.js';

export {
  UnitDefinitionError,
  UnitInputValidationError,
  UnitOutputValidationError,
  SignatureMismatchError,
  SignatureFormatError,
  SsrfBlockedError,
  FetchTimeoutError,
  HttpAuthError,
} from './errors.js';

export { pii, parsePii, PII_TAGS, type PiiTag } from './pii.js';

export type { Logger } from './ctx/logger.js';
export type { SafeFetch, SafeFetchOptions, SafeFetchResponse } from './ctx/fetch.js';
export type {
  RunContext,
  RunMode,
  KvStore,
  UsageRecord,
  WaitForOptions,
  Suspender,
  InferInput,
  InferOutput,
} from './ctx/types.js';
export { computeIdempotencyKey } from './ctx/idempotency.js';
export {
  getAccessToken,
  getConnectionField,
  requireConnectionField,
  type OAuth2Connection,
  type FieldsConnection,
  type ConnectionCredential,
} from './ctx/connection.js';
export {
  verifyHmac,
  verifyHmacSha256,
  verifyStripeSignature,
  verifyGithubSignature,
  type HmacAlgorithm,
  type VerifyHmacOptions,
} from './ctx/signatures.js';

export { assertOk, extractApiErrorMessage, type AssertOkOptions } from './ctx/http-error.js';

export {
  defineOAuth2Provider,
  isOAuth2ProviderDefinition,
  OAUTH2_PROVIDER_BRAND,
  type OAuth2ProviderDefinition,
  type DefineOAuth2ProviderInput,
  type OAuthAccountContext,
} from './oauth.js';

export {
  defineAuthScheme,
  isAuthSchemeDefinition,
  AUTH_SCHEME_BRAND,
  type AuthSchemeType,
  type AuthSchemeDefinition,
  type DefineAuthSchemeInput,
} from './auth-scheme.js';

export const SDK_PACKAGE_VERSION = '0.0.0';
