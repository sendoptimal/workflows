import { defineUnitPack } from '@ncb/sdk';
import { pipedriveOAuth } from './auth.js';
import { pipedriveUnits } from './units.js';
import {
  dealAdded,
  dealUpdated,
  dealWon,
  dealLost,
  dealDeleted,
  dealStageChanged,
  personAdded,
  personUpdated,
  personDeleted,
  organizationAdded,
  organizationUpdated,
  activityAdded,
  activityUpdated,
  noteAdded,
  leadAdded,
  leadUpdated,
  projectAdded,
  newDeal,
  newPerson,
} from './triggers.js';

const pack = defineUnitPack({
  key: 'pipedrive',
  displayName: 'Pipedrive',
  version: '0.2.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=pipedrive.com&sz=64',
  oauthProviders: [pipedriveOAuth],
  units: [...pipedriveUnits],
  triggers: [
    dealAdded,
    dealUpdated,
    dealWon,
    dealLost,
    dealDeleted,
    dealStageChanged,
    personAdded,
    personUpdated,
    personDeleted,
    organizationAdded,
    organizationUpdated,
    activityAdded,
    activityUpdated,
    noteAdded,
    leadAdded,
    leadUpdated,
    projectAdded,
    newDeal,
    newPerson,
  ],
});

export default pack;
export { pipedriveOAuth } from './auth.js';
export * from './units.js';
export * from './triggers.js';
