import { defineUnitPack } from '@ncb/sdk';
import { postgresConnection } from './auth.js';
import { postgresTriggers } from './triggers.js';
import { postgresUnits } from './units.js';

const pack = defineUnitPack({
  key: 'postgres',
  displayName: 'PostgreSQL',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=postgresql.org&sz=64',
  authSchemes: [postgresConnection],
  units: [...postgresUnits],
  triggers: [...postgresTriggers],
});

export default pack;
export { postgresConnection } from './auth.js';
export * from './client.js';
export * from './triggers.js';
export * from './units.js';
