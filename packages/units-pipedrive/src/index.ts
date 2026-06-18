import { defineUnitPack } from '@ncb/sdk';
import { pipedriveOAuth } from './auth.js';
import { pipedriveUnits } from './units.js';
import {
  dealAdded,
  dealUpdated,
  dealWon,
  dealLost,
  personAdded,
  personUpdated,
  organizationAdded,
  activityAdded,
  noteAdded,
  newDeal,
  newPerson,
} from './triggers.js';

const pack = defineUnitPack({
  key: 'pipedrive',
  displayName: 'Pipedrive',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=pipedrive.com&sz=64',
  oauthProviders: [pipedriveOAuth],
  units: [...pipedriveUnits],
  triggers: [
    dealAdded,
    dealUpdated,
    dealWon,
    dealLost,
    personAdded,
    personUpdated,
    organizationAdded,
    activityAdded,
    noteAdded,
    newDeal,
    newPerson,
  ],
});

export default pack;
export { pipedriveOAuth } from './auth.js';
export * from './units.js';
export * from './triggers.js';
