import { defineUnitPack } from '@ncb/sdk';
import { googleDriveOAuth } from './auth.js';
import { googleDriveUnits } from './units.js';
import { googleDriveTriggers } from './triggers.js';

const pack = defineUnitPack({
  key: 'google_drive',
  displayName: 'Google Drive',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=drive.google.com&sz=64',
  oauthProviders: [googleDriveOAuth],
  units: [...googleDriveUnits],
  triggers: [...googleDriveTriggers],
});

export default pack;
export { googleDriveOAuth } from './auth.js';
export * from './units.js';
export * from './triggers.js';
