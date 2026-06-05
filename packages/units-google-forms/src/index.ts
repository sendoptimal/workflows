import { defineUnitPack } from '@ncb/sdk';
import { googleFormsOAuth } from './auth.js';
import {
  formsGetForm, formsListResponses, formsGetResponse,
  formsCreateForm, formsAddQuestion, formsUpdateFormInfo, formsDeleteItem,
} from './units.js';
import { newFormResponse } from './triggers.js';

const pack = defineUnitPack({
  key: 'google_forms',
  displayName: 'Google Forms',
  version: '1.0.0',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/forms_2020q4_48dp.png',
  oauthProviders: [googleFormsOAuth],
  units: [
    // Read
    formsGetForm, formsListResponses, formsGetResponse,
    // Write
    formsCreateForm, formsAddQuestion, formsUpdateFormInfo, formsDeleteItem,
  ],
  triggers: [newFormResponse],
});

export default pack;
export { googleFormsOAuth, newFormResponse };
