import { z } from 'zod';
import { defineAuthScheme } from '@ncb/sdk';

/**
 * Mailgun authenticates API requests with HTTP Basic auth: username is the
 * literal string `api`, password is the private API key (or a domain sending
 * key). Docs: https://documentation.mailgun.com/docs/mailgun/api-reference/mg-auth
 *
 * Region matters: a domain created in the EU region MUST use the EU host
 * (api.eu.mailgun.net); calling the US host returns 401, which looks like a bad
 * key. We capture `region` so units can pick the right base URL.
 *
 * Webhook signature verification uses a SEPARATE secret — the Webhook Signing
 * Key (Settings → API Keys → Webhook Signing Key), NOT the API key. It is
 * optional here so send-only connections don't need it; triggers require it.
 *
 * Field values are stored encrypted by the platform and surface to units as
 * `ctx.connection.fields.<name>`. Packs read them via `requireConnectionField`.
 */
export const mailgunApiKey = defineAuthScheme({
  key: 'apiKey',
  displayName: 'Mailgun API Key',
  type: 'apikey',
  description:
    'Paste your Mailgun private API key (or a domain sending key), your verified ' +
    'sending domain, and the region the domain lives in. For event triggers, also ' +
    'paste the Webhook Signing Key (Settings → API Keys → Webhook Signing Key). ' +
    'Find keys at https://app.mailgun.com/settings/api_security',
  fields: z.object({
    apiKey: z.string().min(8).meta({
      title: 'Private API Key',
      description: 'Your Mailgun private API key or a domain sending key.',
      writeOnly: true,
    }),
    domain: z.string().min(3).meta({
      title: 'Sending Domain',
      description: 'Your verified Mailgun domain, e.g. mg.example.com (or the sandbox domain).',
    }),
    region: z.enum(['us', 'eu']).default('us').meta({
      title: 'Region',
      description: 'The region your Mailgun domain was created in (US or EU).',
    }),
    webhookSigningKey: z.string().optional().meta({
      title: 'Webhook Signing Key (optional)',
      description:
        'Separate secret used to verify inbound event webhooks. Required only for event triggers.',
      writeOnly: true,
    }),
  }),
});
