import { defineUnitPack } from '@ncb/sdk';
import { calendlyOAuth } from './auth.js';
import { getCurrentUser, listEventTypes, listEvents, getEvent } from './units.js';
import {
  eventCanceled,
  inviteeCanceled,
  inviteeCreated,
  inviteeNoShow,
  meetingRecapCreated,
} from './triggers.js';

const pack = defineUnitPack({
  key: 'calendly',
  displayName: 'Calendly',
  version: '1.0.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=calendly.com&sz=64',
  oauthProviders: [calendlyOAuth],
  units: [getCurrentUser, listEventTypes, listEvents, getEvent],
  triggers: [
    eventCanceled,       // Event Canceled (Polling)
    inviteeCanceled,     // Invitee Canceled (Instant)
    inviteeCreated,      // Invitee Created (Instant)
    inviteeNoShow,       // Invitee No Show Created (Instant)
    meetingRecapCreated, // Routing Form Submission Created (Instant)
  ],
});

export default pack;
export {
  calendlyOAuth,
  getCurrentUser, listEventTypes, listEvents, getEvent,
  eventCanceled, inviteeCanceled, inviteeCreated, inviteeNoShow, meetingRecapCreated,
};
