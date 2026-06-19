import { defineUnitPack } from '@ncb/sdk';
import { fathomOAuth } from './auth.js';
import { fathomTriggers } from './triggers.js';
import { fathomUnits } from './units.js';

const pack = defineUnitPack({
  key: 'fathom',
  displayName: 'Fathom',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=fathom.video&sz=64',
  oauthProviders: [fathomOAuth],
  units: [...fathomUnits],
  triggers: [...fathomTriggers],
});

export default pack;
export { fathomOAuth } from './auth.js';
export * from './triggers.js';
export * from './units.js';
export { verifySvixSignature } from './svix.js';
