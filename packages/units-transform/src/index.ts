import { defineUnitPack } from '@ncb/sdk';
import {
  textUppercase, textLowercase, textTrim, textLength,
  textReplace, textSplit, textJoin, textExtract, textCapitalize,
  emailDomain,
  numberAdd, numberFormat, numberRound,
  template, json, dateParse,
  // legacy
  text, number,
} from './units.js';

const pack = defineUnitPack({
  key: 'transform',
  displayName: 'Transform',
  version: '1.0.0',
  units: [
    // Text
    textUppercase, textLowercase, textCapitalize, textTrim, textLength,
    textReplace, textSplit, textJoin, textExtract,
    // Email
    emailDomain,
    // Number
    numberAdd, numberFormat, numberRound,
    // Template / Date
    template, json, dateParse,
    // legacy (hidden from catalog by keeping them but not prominent)
    text, number,
  ],
});

export default pack;
export {
  textUppercase, textLowercase, textCapitalize, textTrim, textLength,
  textReplace, textSplit, textJoin, textExtract, emailDomain,
  numberAdd, numberFormat, numberRound,
  template, json, dateParse, text, number,
};
