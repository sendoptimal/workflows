import { defineUnitPack } from '@ncb/sdk';
import { wishflowAiUnits } from './units.js';

const pack = defineUnitPack({
  key: 'wishflow_ai',
  displayName: 'AI by WishFlow',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=wishup.co&sz=64',
  units: [...wishflowAiUnits],
});

export default pack;
export * from './units.js';
export { stripThinking, parseJsonLoose } from './bedrock.js';
