import { defineUnitPack } from '@ncb/sdk';
import { googleFormsOAuth } from './auth.js';
import { googleFormsUnits } from './units.js';
import { newFormResponse, newFormResponseCreated } from './triggers.js';

const pack = defineUnitPack({
  key: 'google_forms',
  displayName: 'Google Forms',
  version: '1.0.0',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  oauthProviders: [googleFormsOAuth],
  units: [...googleFormsUnits],
  triggers: [newFormResponse, newFormResponseCreated],
});

export default pack;
export { googleFormsOAuth } from './auth.js';
export * from './units.js';
export * from './triggers.js';
