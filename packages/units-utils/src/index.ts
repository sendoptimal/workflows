import { defineUnitPack } from '@ncb/sdk';
import { uuid } from './units/uuid.js';
import { hash } from './units/hash.js';
import { base64Encode, base64Decode } from './units/base64.js';

const pack = defineUnitPack({
  key: 'utils',
  displayName: 'Utilities',
  version: '0.1.0',
  units: [uuid, hash, base64Encode, base64Decode],
});

export default pack;
export { uuid, hash, base64Encode, base64Decode };
