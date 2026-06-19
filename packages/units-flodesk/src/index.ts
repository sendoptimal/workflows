import { defineUnitPack } from '@ncb/sdk';
import { flodeskApiKey } from './auth.js';
import { flodeskTriggers } from './triggers.js';
import { flodeskUnits } from './units.js';

const pack = defineUnitPack({
  key: 'flodesk',
  displayName: 'Flodesk',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=flodesk.com&sz=64',
  authSchemes: [flodeskApiKey],
  units: [...flodeskUnits],
  triggers: [...flodeskTriggers],
});

export default pack;
export { flodeskApiKey } from './auth.js';
export * from './triggers.js';
export * from './units.js';
