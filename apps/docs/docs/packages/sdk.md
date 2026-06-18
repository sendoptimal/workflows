---
sidebar_position: 1
title: '@ncb/sdk'
---

# @ncb/sdk

The **public-shape API** that every unit pack is built against. Internal-only — there is no external developer SDK. The SDK is a _type contract_; the engine injects concrete implementations of those types at runtime.

## Exports

Subpath map (`packages/sdk/package.json`):

| Specifier             | What's there                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@ncb/sdk`            | `defineUnit`, `defineVersionedUnit`, `defineTrigger`, `defineUnitPack`, `defineOAuth2Provider`, `defineAuthScheme`, all types, errors, brand symbols, `SDK_PACKAGE_VERSION`, `computeIdempotencyKey`, capability types (`SafeFetch`, `KvStore`, `Suspender`, `RunContext`), trigger types (`PollingTriggerDefinition`, `PollContext`, `PollResult`, `WebhookTriggerDefinition`, `WebhookLifecycleContext`, `WebhookRegistration`, `WebhookVerifyContext`), `AuthSchemeDefinition` |
| `@ncb/sdk/pii`        | `pii(...)`, `parsePii(...)`, `PiiTag`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `@ncb/sdk/signatures` | `verifyHmac`, `verifyHmacSha256`, `verifyStripeSignature`, `verifyGithubSignature`                                                                                                                                                                                                                                                                                                                                                                                                |

Internal file layout (not all surfaced as separate import paths):

```
packages/sdk/src/
├── define-unit.ts
├── define-versioned-unit.ts
├── define-trigger.ts
├── define-pack.ts
├── oauth.ts                defineOAuth2Provider, OAuth2ProviderDefinition
├── auth-scheme.ts          defineAuthScheme, AuthSchemeDefinition, AUTH_SCHEME_BRAND
├── errors.ts
├── pii.ts
├── validate.ts             zod helpers used by the engine
└── ctx/
    ├── types.ts            RunContext, SafeFetch, KvStore, Suspender, WaitForOptions
    ├── fetch.ts            SafeFetch contract (impl injected by engine)
    ├── idempotency.ts      computeIdempotencyKey
    ├── logger.ts           Logger interface
    └── signatures.ts       webhook signature verifiers
```

## The four factories

### `defineUnit`

Single-version unit. Inputs and outputs are Zod schemas; the `run` handler is fully typed by them.

```ts
import { defineUnit } from '@ncb/sdk';
import { z } from 'zod';

export const uuid = defineUnit({
  key: 'uuid',
  displayName: 'Generate UUID',
  category: 'utility',
  version: 1,
  inputs: z.object({}),
  outputs: z.object({ id: z.string().uuid() }),
  run: async (ctx) => ({ id: crypto.randomUUID() }),
});
```

### `defineVersionedUnit`

Same `unit.key` shipped with multiple coexisting implementations. Old flows pinned to v1 keep working; new flows pick `defaultVersion`.

```ts
defineVersionedUnit({
  key: 'http_get',
  displayName: 'HTTP GET',
  category: 'api',
  defaultVersion: 2,
  versions: {
    1: { inputs: schemaV1, outputs: outV1, run: runV1 },
    2: { inputs: schemaV2, outputs: outV2, run: runV2 },
  },
});
```

### `defineTrigger`

Discriminated by `type`. Polling triggers must supply a `dedupeKey(sample)` extractor and a `poll()` function. Webhook triggers may supply lifecycle hooks (`register`, `unregister`, `verify`, `fetchSamples`).

```ts
// Webhook trigger with full lifecycle
defineTrigger({
  type: 'webhook',
  key: 'github.push',
  displayName: 'GitHub push',
  sampleSchema: z.object({
    /* webhook body */
  }),
  register: async (ctx) => {
    // Call external API to create webhook, return { externalId, signingKey? }
    return { externalId: 'hook_123', signingKey: 'whsec_...' };
  },
  unregister: async (ctx) => {
    /* DELETE the webhook at provider */
  },
  verify: (ctx) => {
    // Verify inbound webhook signature; throw to reject
    verifyGithubSignature(ctx.raw, ctx.headers, ctx.signingKey);
  },
});

// Polling trigger
defineTrigger({
  type: 'polling',
  key: 'new_row',
  displayName: 'New spreadsheet row',
  sampleSchema: z.object({ rowIndex: z.number(), values: z.array(z.string()) }),
  dedupeKey: (item) => `${item.rowIndex}`,
  poll: async (ctx) => {
    const rows = await ctx.fetch(`https://sheets.googleapis.com/...`);
    return { items: rows, nextCursor: String(rows.at(-1)?.rowIndex ?? ctx.cursor) };
  },
});
```

Types: `'webhook' | 'schedule' | 'manual' | 'polling'`.

### `defineUnitPack`

Bundles units + triggers into an installable pack. **Default-export this** so the worker registry picks it up.

```ts
export default defineUnitPack({
  key: 'utils',
  displayName: 'Utilities',
  version: '0.1.0',
  units: [uuid, hash, base64Encode, base64Decode],
  triggers: [],
});
```

### `defineOAuth2Provider`

Packs that need OAuth (Gmail, Pipedrive, Drive, GitHub, …) declare the provider; the API's [OAuth broker](../apps/api#oauth-broker-routesoauthts) handles the full authorize → callback → token-exchange dance and writes credentials through `services/connections.ts`.

```ts
export const googleOAuth = defineOAuth2Provider({
  packKey: 'gmail',
  authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  scopes: ['https://www.googleapis.com/auth/gmail.send'],
  usePkce: true,
  // optional: customise client-id env-var name, extra params, etc.
});
```

The broker reads the provider definition by `packKey`; units never see refresh tokens — they receive a typed `ctx.connection` object that the engine populates per step.

### `defineAuthScheme`

For non-OAuth authentication (API keys, basic auth, HMAC, SigV4, custom headers). The API serialises the `fields` Zod schema to JSON Schema and renders it in the connection-create modal.

```ts
import { defineAuthScheme } from '@ncb/sdk';
import { z } from 'zod';

export const hubspotApiKey = defineAuthScheme({
  key: 'hubspot_api_key',
  displayName: 'HubSpot API Key',
  type: 'apikey',
  fields: z.object({
    apiKey: z.string().min(1).describe('Your HubSpot private app token'),
  }),
});
```

Supported `type` values: `'apikey' | 'basic' | 'custom-header' | 'hmac' | 'sigv4'`.

Brand: `AUTH_SCHEME_BRAND = Symbol.for('ncb.sdk.authScheme')`. Runtime guard: `isAuthSchemeDefinition(x)`.

Packs declare auth schemes in the pack definition:

```ts
export default defineUnitPack({
  key: 'hubspot',
  // ...
  authSchemes: [hubspotApiKey],
});
```

## `RunContext`

What the engine injects when it calls `unit.run(ctx)`:

```ts
interface RunContext<TInput, TConnection = undefined> {
  // Data
  inputs: TInput;
  connection: TConnection; // resolved auth token / OAuth account

  // Identity
  runId: string;
  stepId: string;
  nodeId: string;
  attempt: number;
  mode: 'live' | 'test';
  idempotencyKey: string; // pre-computed for this attempt

  // Capabilities (engine-provided)
  logger: Logger;
  fetch: SafeFetch; // SSRF-guarded
  kv: KvStore; // per-flow get/set/del
  recordUsage: (u: UsageRecord) => void;
  waitFor: Suspender['waitFor']; // suspend until event
  sleep: Suspender['sleep']; // suspend for duration
  abortSignal: AbortSignal;
  emit: (level, msg, meta?) => void; // structured log to run_events
}
```

:::note Implementation status
`fetch`, `waitFor`, and `sleep` are currently stubbed in [`packages/engine/src/context.ts`](https://github.com/). Schemas and brands are real; runtime injection is being filled in.
:::

## Brand symbols

Every factory tags its output with a `Symbol.for(...)` brand so the registry can identify pack-shaped objects across module boundaries:

```ts
UNIT_BRAND = Symbol.for('ncb.sdk.unit');
VERSIONED_UNIT_BRAND = Symbol.for('ncb.sdk.versionedUnit');
TRIGGER_BRAND = Symbol.for('ncb.sdk.trigger');
PACK_BRAND = Symbol.for('ncb.sdk.pack');
```

Runtime guards: `isUnitDefinition`, `isVersionedUnitDefinition`, `isTriggerDefinition`, `isUnitPackDefinition`.

## Errors

| Error                       | When                               |
| --------------------------- | ---------------------------------- |
| `UnitDefinitionError`       | invalid pack/unit declaration      |
| `UnitInputValidationError`  | input failed `inputs.parse(...)`   |
| `UnitOutputValidationError` | output failed `outputs.parse(...)` |
| `SignatureMismatchError`    | HMAC compare failed                |
| `SignatureFormatError`      | header malformed                   |
| `SsrfBlockedError`          | `ctx.fetch` blocked a destination  |
| `FetchTimeoutError`         | `ctx.fetch` exceeded timeout       |

## Helpers

- **`computeIdempotencyKey(parts)`** — deterministic SHA-256 over canonical JSON; used by the engine and available to unit authors for nested side effects.
- **`pii('email' | 'phone' | ...)`** — returns a canonical marker string. Wrap PII fields in unit output so the engine redacts them from logs.
- **Signature verifiers** — see [Security](../architecture/security#signature-verification).

## Versioning

`SDK_PACKAGE_VERSION` is exported as a string constant. Packs record the SDK version they were built against; the engine rejects packs built against an incompatible major. Enforced by the [`sdk-compat`](../contracts/overview) contract.

## End-to-end walkthrough — build a Slack-poster unit

A realistic unit that posts to Slack via an incoming-webhook connection, with HMAC-verified webhook trigger response, retries, PII tagging, and SSRF safety.

### Step 1. Define the connection shape

```ts
// src/connections.ts
import { z } from 'zod';

export const SlackWebhookConnection = z.object({
  webhookUrl: z.string().url().startsWith('https://hooks.slack.com/'),
  channel: z.string().optional(),
});
```

### Step 2. Define the unit

```ts
// src/units/slack-post.ts
import { z } from 'zod';
import { defineUnit, computeIdempotencyKey } from '@ncb/sdk';
import { pii } from '@ncb/sdk/pii';
import { SlackWebhookConnection } from '../connections.js';

export const slackPost = defineUnit({
  key: 'slack_post',
  displayName: 'Post to Slack',
  category: 'notification',
  version: 1,
  connection: SlackWebhookConnection,
  inputs: z.object({
    text: z.string().min(1).max(40_000),
    user: z.object({ id: z.string(), email: z.string().email() }).optional(),
  }),
  outputs: z.object({
    ok: z.literal(true),
    postedBy: z.object({ id: z.string(), email: z.string() }).optional(),
  }),
  run: async (ctx) => {
    // ctx.fetch enforces SSRF + timeout. The .startsWith check above
    // already rules out non-Slack hosts at validate time.
    const res = await ctx.fetch(ctx.connection.webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': ctx.idempotencyKey, // safe under retry
      },
      body: JSON.stringify({
        text: ctx.inputs.text,
        channel: ctx.connection.channel,
      }),
    });

    if (!res.ok) {
      // Make 5xx retryable, 4xx not.
      const retryable = res.status >= 500;
      throw Object.assign(new Error(`slack ${res.status}`), {
        code: 'slack.api_error',
        retryable,
      });
    }

    ctx.recordUsage({ kind: 'http.request', units: 1 });

    return {
      ok: true,
      postedBy: ctx.inputs.user && {
        id: ctx.inputs.user.id,
        email: pii('email')(ctx.inputs.user.email), // redacted in logs
      },
    };
  },
});
```

### Step 3. Bundle into a pack

```ts
// src/index.ts
import { defineUnitPack } from '@ncb/sdk';
import { slackPost } from './units/slack-post.js';

export default defineUnitPack({
  key: 'slack',
  displayName: 'Slack',
  version: '0.1.0',
  units: [slackPost],
  triggers: [],
});
```

Add to [`packages/unit-slack/package.json`](https://github.com/):

```jsonc
{
  "name": "@ncb/unit-slack",
  "version": "0.1.0",
  "keywords": ["ncb-unit-pack"], //  ← discovery gate
  "exports": { ".": { "import": "./dist/index.js" } },
}
```

### Step 4. What happens at runtime

```mermaid
sequenceDiagram
  participant Eng as Engine
  participant Reg as UnitRegistry
  participant SB as Sandbox (isolated-vm)
  participant Slack

  Eng->>Reg: getUnit('slack', '0.1.0', 'slack_post')
  Reg-->>Eng: { inputs, outputs, run, connection }
  Eng->>Eng: inputs.safeParse(resolved)
  Eng->>Eng: connection.safeParse(stored creds)
  Eng->>SB: run(ctx)
  SB->>Slack: POST (ctx.fetch → SSRF-checked)
  Slack-->>SB: 200 ok
  SB-->>Eng: { ok: true, postedBy }
  Eng->>Eng: outputs.safeParse(result)
  Eng->>Eng: append step.succeeded (postedBy.email redacted)
```

A Slack 503 → retryable error → same `idempotencyKey` next attempt → Slack dedupes server-side, no duplicate message.

Invalid inputs (e.g. text too long) → `engine.input_invalid` → **non-retryable**, run fails fast (see [walker behaviour](./engine#walker-behaviour)).
