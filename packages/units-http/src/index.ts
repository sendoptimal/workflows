import { defineUnitPack } from '@ncb/sdk';
import { httpRequest, httpGet, httpPost } from './units.js';
import { incomingWebhook } from './triggers.js';

const pack = defineUnitPack({
  key: 'http',
  displayName: 'HTTP',
  version: '0.1.0',
  units: [httpRequest, httpGet, httpPost],
  triggers: [incomingWebhook],
});

export default pack;
export { httpRequest, httpGet, httpPost, incomingWebhook };
