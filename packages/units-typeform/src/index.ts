import { defineUnitPack } from '@ncb/sdk';
import { typeformOAuth } from './auth.js';
import { typeformTriggers } from './triggers.js';
import { typeformUnits } from './units.js';

const pack = defineUnitPack({
  key: 'typeform',
  displayName: 'Typeform',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=typeform.com&sz=64',
  oauthProviders: [typeformOAuth],
  units: [...typeformUnits],
  triggers: [...typeformTriggers],
});

export default pack;
export { typeformOAuth } from './auth.js';
export * from './triggers.js';
export * from './units.js';
