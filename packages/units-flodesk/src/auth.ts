import { z } from 'zod';
import { defineAuthScheme } from '@ncb/sdk';

/**
 * Flodesk authenticates private integrations with an API key sent via HTTP
 * Basic auth: the API key is the username and the password is empty, i.e.
 * `Authorization: Basic base64("<API_KEY>:")`.
 * Docs: https://developers.flodesk.com/ (Authentication).
 *
 * (Flodesk also offers OAuth2 for approved partner integrations; API keys are
 * available to any paid Flodesk account, so we use the key here. The stored
 * field surfaces to units as `ctx.connection.fields.apiKey`, read via
 * requireConnectionField.)
 */
export const flodeskApiKey = defineAuthScheme({
  key: 'apiKey',
  displayName: 'Flodesk API Key',
  type: 'apikey',
  description:
    'Paste your Flodesk API key. Find or create one in Flodesk under ' +
    'My Account → Integrations → API keys (paid accounts only).',
  fields: z.object({
    apiKey: z.string().min(8).meta({
      title: 'API Key',
      description: 'Your Flodesk API key.',
      // Render masked; never display in clear text.
      writeOnly: true,
    }),
  }),
});
