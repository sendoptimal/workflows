import { defineUnitPack } from '@ncb/sdk';
import { jiraOAuth } from './auth.js';
import { jiraUnits } from './units.js';
import { jiraTriggers } from './triggers.js';

const pack = defineUnitPack({
  key: 'jira',
  displayName: 'Jira',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=atlassian.com&sz=64',
  oauthProviders: [jiraOAuth],
  units: [...jiraUnits],
  triggers: [...jiraTriggers],
});

export default pack;
export { jiraOAuth } from './auth.js';
export { toADF, isAdfDoc, type AdfDoc } from './adf.js';
export * from './units.js';
export * from './triggers.js';
