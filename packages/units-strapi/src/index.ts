import { defineUnitPack } from '@ncb/sdk';
import { strapiApiToken } from './auth.js';
import { strapiTriggers } from './triggers.js';
import { strapiUnits } from './units.js';

const pack = defineUnitPack({
  key: 'strapi',
  displayName: 'Strapi',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=strapi.io&sz=64',
  authSchemes: [strapiApiToken],
  units: [...strapiUnits],
  triggers: [...strapiTriggers],
});

export default pack;
export { strapiApiToken } from './auth.js';
export * from './triggers.js';
export * from './units.js';
