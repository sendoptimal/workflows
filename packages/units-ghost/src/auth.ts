import { z } from 'zod';
import { defineAuthScheme } from '@ncb/sdk';

/**
 * Ghost authenticates via a Custom Integration, which provides an Admin API key
 * (`id:secret`), a Content API key, and the site API URL.
 * Docs: https://docs.ghost.org/integrations/custom-integrations/
 *
 * We require the Admin API key (used to mint per-request JWTs for all
 * write/admin operations and to register webhooks) and the API URL. The Content
 * API key is optional — only used by read-only Content API units.
 *
 * Create one at: Ghost Admin → Settings → Advanced → Integrations → Add custom integration.
 */
export const ghostApiKey = defineAuthScheme({
  key: 'adminApi',
  displayName: 'Ghost Custom Integration',
  type: 'apikey',
  description:
    'From your Ghost site: Settings → Advanced → Integrations → Add custom integration. ' +
    'Paste the Admin API Key and your site URL.',
  fields: z.object({
    adminApiKey: z
      .string()
      .regex(/^[0-9a-f]+:[0-9a-f]+$/i, 'Admin API key looks like "id:secret" (both hex).')
      .meta({
        title: 'Admin API Key',
        description: 'The Admin API Key from your Custom Integration, in the form id:secret.',
        // Contains a secret half — render masked, never in clear text.
        writeOnly: true,
      }),
    apiUrl: z.string().url().meta({
      title: 'API URL',
      description: 'Your Ghost site URL, e.g. https://your-site.ghost.io',
    }),
    contentApiKey: z.string().optional().meta({
      title: 'Content API Key (optional)',
      description: 'Only needed for read-only Content API units.',
    }),
  }),
});
