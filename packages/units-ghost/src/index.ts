import { defineUnitPack } from '@ncb/sdk';
import { ghostApiKey } from './auth.js';
import { ghostTriggers } from './triggers.js';
import { ghostUnits } from './units.js';

const pack = defineUnitPack({
  key: 'ghost',
  displayName: 'Ghost',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=ghost.org&sz=64',
  authSchemes: [ghostApiKey],
  units: [...ghostUnits],
  triggers: [...ghostTriggers],
});

export default pack;
export { ghostApiKey } from './auth.js';
export * from './triggers.js';
export * from './units.js';
export { mintAdminToken, adminApiBase } from './ghost.js';
