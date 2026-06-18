import { z } from 'zod';
import { defineAuthScheme } from '@ncb/sdk';

/**
 * Stripe authenticates API requests with a secret key sent as a Bearer token.
 * Docs: https://docs.stripe.com/keys and https://docs.stripe.com/api/authentication
 *
 * We use a **restricted API key** (recommended) rather than full OAuth/Connect:
 * the user pastes a key scoped to the resources this pack touches. To use the
 * webhook triggers, the key needs write access to "Webhook Endpoints"
 * (https://docs.stripe.com/api/webhook_endpoints/create); actions need write
 * access to the resources they create (Customers, PaymentIntents, etc.).
 *
 * The field value is stored encrypted by the platform and surfaces to units as
 * `ctx.connection.fields.secretKey`.
 */
export const stripeApiKey = defineAuthScheme({
  key: 'apiKey',
  displayName: 'Stripe API Key',
  type: 'apikey',
  description:
    'Paste a Stripe secret or restricted API key (starts with sk_ or rk_). ' +
    'For webhook triggers the key needs write access to Webhook Endpoints. ' +
    'Find or create keys at https://dashboard.stripe.com/apikeys',
  fields: z.object({
    secretKey: z
      .string()
      .min(12)
      .regex(/^(sk|rk)_/, 'Stripe secret keys start with "sk_" or "rk_"')
      .meta({
        title: 'Secret API Key',
        description: 'Your Stripe secret or restricted key (sk_live_…, sk_test_…, or rk_…).',
        // Render as a masked password input; never show the key in clear text.
        writeOnly: true,
      }),
  }),
});
