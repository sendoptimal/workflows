import { defineUnitPack } from '@ncb/sdk';
import { workflowsAiUnits } from './units.js';

const pack = defineUnitPack({
  key: 'workflows_ai',
  displayName: 'AI by Workflows',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=wishup.co&sz=64',
  units: [...workflowsAiUnits],
});

export default pack;
export * from './units.js';
export { stripThinking, parseJsonLoose } from './bedrock.js';
