import { defineUnitPack } from '@ncb/sdk';
import { hubspotOAuth } from './auth.js';
import { createContact, getContact, listContacts, createDeal, updateDeal, listDeals, createCompany } from './units.js';
import { contactCreated, dealCreated, newContact, newDeal } from './triggers.js';

const pack = defineUnitPack({
  key: 'hubspot',
  displayName: 'HubSpot',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=hubspot.com&sz=64',
  oauthProviders: [hubspotOAuth],
  units: [createContact, getContact, listContacts, createDeal, updateDeal, listDeals, createCompany],
  triggers: [contactCreated, dealCreated, newContact, newDeal],
});

export default pack;
export { hubspotOAuth, createContact, getContact, listContacts, createDeal, updateDeal, listDeals, createCompany, contactCreated, dealCreated };
