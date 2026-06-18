import { z } from 'zod';
import { defineAuthScheme } from '@ncb/sdk';

/**
 * Strapi v5 authenticates REST requests with an API token sent as a Bearer
 * token (https://docs.strapi.io/cms/features/api-tokens). Create one in the
 * Strapi admin under Settings → API Tokens (Full access or a Custom token with
 * the permissions the flow needs).
 *
 * Webhooks are configured separately in the Strapi admin (Settings → Webhooks),
 * so the API token is only used for the action units, not the triggers.
 */
export const strapiApiToken = defineAuthScheme({
  key: 'apiToken',
  displayName: 'Strapi API Token',
  type: 'apikey',
  description:
    'Create an API token in your Strapi admin: Settings → API Tokens → Create new API Token (Full access). ' +
    'Then enter your Strapi server URL.',
  fields: z.object({
    baseUrl: z.string().url().meta({
      title: 'Strapi URL',
      description: 'Your Strapi server URL, e.g. https://my-strapi.example.com',
    }),
    apiToken: z.string().min(10).meta({
      title: 'API Token',
      description: 'A Strapi API token (Settings → API Tokens).',
      // Secret — render masked, never in clear text.
      writeOnly: true,
    }),
  }),
});
