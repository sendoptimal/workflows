import { defineUnitPack } from '@ncb/sdk';
import { filter, passthrough, setVars, delay, branch, router } from './units.js';

const pack = defineUnitPack({
  key: 'control',
  displayName: 'Control flow',
  version: '0.1.0',
  units: [filter, passthrough, setVars, delay, branch, router],
});

export default pack;
export { filter, passthrough, setVars, delay, branch, router };
