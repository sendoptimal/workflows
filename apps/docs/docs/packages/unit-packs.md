---
sidebar_position: 10
title: Unit packs
---

# Unit packs

Pre-built integration packs that ship with the platform. Each pack is a separate workspace package discovered at boot by the worker's [registry scanner](../apps/worker#unit-pack-registry).

## Anatomy of a pack

Every pack default-exports a `defineUnitPack(...)` and optionally declares auth (OAuth providers or auth schemes) and triggers:

```
packages/units-<name>/
├── package.json          keywords: ["ncb-unit-pack"]
├── src/
│   ├── index.ts          default export = defineUnitPack(...)
│   ├── units.ts          unit definitions
│   ├── triggers.ts       trigger definitions (webhook / polling / schedule)
│   └── auth.ts           defineOAuth2Provider / defineAuthScheme
└── __tests__/            unit + lifecycle tests
```

## Available packs

### Core packs (no auth required)

| Package                | Pack key    | Units                                            | Triggers                              |
| ---------------------- | ----------- | ------------------------------------------------ | ------------------------------------- |
| `@ncb/units-http`      | `http`      | `httpRequest`, `httpGet`, `httpPost`             | `incomingWebhook` (webhook — generic) |
| `@ncb/units-transform` | `transform` | `template`, `text`, `number`, `json`             | —                                     |
| `@ncb/units-control`   | `control`   | `filter`, `setVars`, `delay`, `branch`, `router` | —                                     |

### Google packs

| Package                    | Pack key        | Units                                                                                  | Triggers                    | Auth                                                     |
| -------------------------- | --------------- | -------------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------- |
| `@ncb/units-google-sheets` | `google_sheets` | `sheetsGetValues`, `sheetsAppendRows`, `sheetsUpdateValues`, `sheetsCreateSpreadsheet` | `newSheetRow` (polling)     | `googleSheetsOAuth` (OAuth2, PKCE, `spreadsheets` scope) |
| `@ncb/units-google-forms`  | `google_forms`  | `formsListResponses`, `formsGetResponse`, `formsGetForm`                               | `newFormResponse` (webhook) | `googleFormsOAuth` (OAuth2, PKCE)                        |

### CRM packs

| Package                | Pack key    | Units                                                                                                           | Triggers                                                           | Auth             |
| ---------------------- | ----------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------- |
| `@ncb/units-hubspot`   | `hubspot`   | `createContact`, `getContact`, `listContacts`, `createDeal`, `updateDeal`, `listDeals`, `createCompany`         | `contactCreated`, `dealCreated`, `newContact`, `newDeal` (webhook) | `hubspotOAuth`   |
| `@ncb/units-pipedrive` | `pipedrive` | `createDeal`, `updateDeal`, `listDeals`, `createPerson`, `updatePerson`, `createOrganization`, `createActivity` | `dealAdded`, `personAdded`, `newDeal`, `newPerson` (webhook)       | `pipedriveOAuth` |

### Scheduling packs

| Package               | Pack key   | Units                                                        | Triggers                                                  | Auth            |
| --------------------- | ---------- | ------------------------------------------------------------ | --------------------------------------------------------- | --------------- |
| `@ncb/units-calendly` | `calendly` | `getCurrentUser`, `listEventTypes`, `listEvents`, `getEvent` | `eventScheduled`, `eventCanceled`, `newInvitee` (webhook) | `calendlyOAuth` |

## How auth works

Packs declare their auth requirements:

- **OAuth2** — via `defineOAuth2Provider(...)`. The API's [OAuth broker](../apps/api#oauth-broker-routesoauthts) handles authorize → callback → token exchange. The worker's [refresher role](../apps/worker#refresher-role-rolesrefresherts) proactively refreshes tokens before expiry.
- **Non-OAuth** — via `defineAuthScheme(...)`. The web UI renders a form from the scheme's `fields` Zod schema. Credentials are envelope-encrypted at rest.

Both types are stored in the `Connection` + `ConnectionVersion` models and injected into `ctx.connection` at runtime.

## How triggers work

| Type         | Lifecycle                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Webhook**  | On deploy: API calls pack's `register()` → provider starts POSTing to `/hooks/:publicId`. On undeploy: `unregister()`. On ingress: `verify()` + HMAC check.                                       |
| **Polling**  | Scheduler fires jobs on `ncb.polls` queue at `pollIntervalSec`. Poller role calls `poll()`, deduplicates via `dedupeKey()`, and enqueues runs for new items. Cursor persisted in `TriggerCursor`. |
| **Schedule** | Scheduler fires `trigger.fire` at the cron expression. Directly enqueues a run.                                                                                                                   |
| **Manual**   | User triggers via the builder UI's "Run test" button.                                                                                                                                             |

## Example: building a new pack

```ts
// packages/units-acme/src/auth.ts
import { defineOAuth2Provider } from '@ncb/sdk';

export const acmeOAuth = defineOAuth2Provider({
  packKey: 'acme',
  authorizationUrl: 'https://acme.com/oauth/authorize',
  tokenUrl: 'https://acme.com/oauth/token',
  scopes: ['read', 'write'],
  usePkce: true,
});
```

```ts
// packages/units-acme/src/units.ts
import { defineUnit } from '@ncb/sdk';
import { z } from 'zod';

export const listItems = defineUnit({
  key: 'list_items',
  displayName: 'List Items',
  category: 'crm',
  version: 1,
  inputs: z.object({ limit: z.number().default(10) }),
  outputs: z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })) }),
  run: async (ctx) => {
    const res = await ctx.fetch('https://api.acme.com/items?limit=' + ctx.inputs.limit, {
      headers: { Authorization: `Bearer ${ctx.connection.accessToken}` },
    });
    return { items: await res.json() };
  },
});
```

```ts
// packages/units-acme/src/index.ts
import { defineUnitPack } from '@ncb/sdk';
import { listItems } from './units';
import { acmeOAuth } from './auth';

export default defineUnitPack({
  key: 'acme',
  displayName: 'Acme CRM',
  version: '0.1.0',
  units: [listItems],
  triggers: [],
  oauthProviders: [acmeOAuth],
});
```

Add `"keywords": ["ncb-unit-pack"]` to `package.json` and the worker will discover it at boot.
