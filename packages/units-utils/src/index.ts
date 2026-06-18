import { defineUnitPack } from '@ncb/sdk';
import { uuid } from './units/uuid.js';
import { hash } from './units/hash.js';
import { base64Encode, base64Decode } from './units/base64.js';
import { stringOps } from './units/string-ops.js';
import { lookupTable, pickFromList } from './units/list-ops.js';
import { csvParse } from './units/csv.js';

const pack = defineUnitPack({
  key: 'utils',
  displayName: 'Utilities',
  version: '0.1.0',
  units: [uuid, hash, base64Encode, base64Decode, stringOps, lookupTable, pickFromList, csvParse],
});

export default pack;
export { uuid, hash, base64Encode, base64Decode, stringOps, lookupTable, pickFromList, csvParse };
