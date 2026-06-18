import { defineUnitPack } from '@ncb/sdk';
import { calendlyOAuth } from './auth.js';
import { calendlyUnits } from './units.js';
import {
  eventCanceled,
  inviteeCanceled,
  inviteeCreated,
  inviteeNoShow,
  routingFormSubmissionCreated,
} from './triggers.js';

const pack = defineUnitPack({
  key: 'calendly',
  displayName: 'Calendly',
  version: '1.0.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=calendly.com&sz=64',
  oauthProviders: [calendlyOAuth],
  units: [...calendlyUnits],
  triggers: [
    eventCanceled, // Event Canceled (Polling)
    inviteeCanceled, // Invitee Canceled (Instant)
    inviteeCreated, // Invitee Created (Instant)
    inviteeNoShow, // Invitee No Show Created (Instant)
    routingFormSubmissionCreated, // Routing Form Submission Created (Instant)
  ],
});

export default pack;
export { calendlyOAuth } from './auth.js';
export * from './units.js';
export * from './triggers.js';
