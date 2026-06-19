import { defineUnitPack } from '@ncb/sdk';
import { googleDocsOAuth } from './auth.js';
import { googleDocsUnits } from './units.js';
import { googleDocsTriggers } from './triggers.js';

const pack = defineUnitPack({
  key: 'google_docs',
  displayName: 'Google Docs',
  version: '0.1.0',
  iconUrl: 'https://ssl.gstatic.com/docs/documents/images/kix-favicon7.ico',
  oauthProviders: [googleDocsOAuth],
  units: [...googleDocsUnits],
  triggers: [...googleDocsTriggers],
});

export default pack;
export { googleDocsOAuth } from './auth.js';
export * from './units.js';
export * from './triggers.js';
