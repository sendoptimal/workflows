import { defineUnitPack } from '@ncb/sdk';
import { githubOAuth } from './auth.js';
import { githubTriggers } from './triggers.js';
import { githubPollingTriggers } from './polling.js';
import { githubUnits } from './units.js';

const pack = defineUnitPack({
  key: 'github',
  displayName: 'GitHub',
  version: '0.2.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=github.com&sz=64',
  oauthProviders: [githubOAuth],
  units: [...githubUnits],
  triggers: [...githubTriggers, ...githubPollingTriggers],
});

export default pack;
export { githubOAuth } from './auth.js';
export * from './triggers.js';
export * from './polling.js';
export * from './units.js';
