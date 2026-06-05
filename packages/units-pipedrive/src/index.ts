import { defineUnitPack } from '@ncb/sdk';
import { pipedriveOAuth } from './auth.js';
import { createDeal, updateDeal, listDeals, createPerson, updatePerson, createOrganization, createActivity } from './units.js';
import { dealAdded, personAdded, newDeal, newPerson } from './triggers.js';

const pack = defineUnitPack({
  key: 'pipedrive',
  displayName: 'Pipedrive',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=pipedrive.com&sz=64',
  oauthProviders: [pipedriveOAuth],
  units: [createDeal, updateDeal, listDeals, createPerson, updatePerson, createOrganization, createActivity],
  triggers: [dealAdded, personAdded, newDeal, newPerson],
});

export default pack;
export { pipedriveOAuth, createDeal, updateDeal, listDeals, createPerson, updatePerson, createOrganization, createActivity, dealAdded, personAdded, newDeal, newPerson };
