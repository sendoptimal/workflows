import { defineUnitPack } from '@ncb/sdk';
import { mailgunApiKey } from './auth.js';
import { mailgunTriggers } from './triggers.js';
import { mailgunUnits } from './units.js';

const pack = defineUnitPack({
  key: 'mailgun',
  displayName: 'Mailgun',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=mailgun.com&sz=64',
  authSchemes: [mailgunApiKey],
  units: [...mailgunUnits],
  triggers: [...mailgunTriggers],
});

export default pack;
export { mailgunApiKey } from './auth.js';
export * from './triggers.js';
export * from './units.js';
