import { defineUnitPack } from '@ncb/sdk';
import { gmailOAuth } from './auth.js';
import { gmailUnits } from './units.js';
import { newEmail } from './triggers.js';

const ICON = 'https://www.gstatic.com/images/branding/product/1x/gmail_2020q4_48dp.png';

const pack = defineUnitPack({
  key: 'gmail',
  displayName: 'Gmail',
  version: '1.0.0',
  iconUrl: ICON,
  oauthProviders: [gmailOAuth],
  units: [...gmailUnits],
  triggers: [newEmail],
});

export default pack;
export { gmailOAuth } from './auth.js';
export * from './units.js';
export * from './triggers.js';
