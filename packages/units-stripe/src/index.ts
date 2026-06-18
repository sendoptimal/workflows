import { defineUnitPack } from '@ncb/sdk';
import { stripeApiKey } from './auth.js';
import { stripeTriggers } from './triggers.js';
import { stripeUnits } from './units.js';

const pack = defineUnitPack({
  key: 'stripe',
  displayName: 'Stripe',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=stripe.com&sz=64',
  authSchemes: [stripeApiKey],
  units: [...stripeUnits],
  triggers: [...stripeTriggers],
});

export default pack;
export { stripeApiKey } from './auth.js';
export * from './triggers.js';
export * from './units.js';
