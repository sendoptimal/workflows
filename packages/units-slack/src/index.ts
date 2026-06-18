import { defineUnitPack } from '@ncb/sdk';
import { slackBotToken, slackWebhookUrl } from './auth.js';
import { slackUnits } from './units.js';

const pack = defineUnitPack({
  key: 'slack',
  displayName: 'Slack',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=slack.com&sz=64',
  authSchemes: [slackBotToken, slackWebhookUrl],
  units: [...slackUnits],
});

export default pack;
export { slackBotToken, slackWebhookUrl } from './auth.js';
export * from './units.js';
