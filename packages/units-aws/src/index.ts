import { defineUnitPack } from '@ncb/sdk';
import { awsSigv4 } from './auth.js';
import { awsUnits } from './units.js';
import { sqsUnits } from './sqs.js';
import { mlUnits } from './ml.js';
import { lambdaUnits } from './lambda.js';

const pack = defineUnitPack({
  key: 'aws',
  displayName: 'AWS',
  version: '0.1.0',
  iconUrl: 'https://www.google.com/s2/favicons?domain=aws.amazon.com&sz=64',
  authSchemes: [awsSigv4],
  units: [...awsUnits, ...sqsUnits, ...mlUnits, ...lambdaUnits],
});

export default pack;
export { awsSigv4 } from './auth.js';
export * from './units.js';
export * from './sqs.js';
export * from './ml.js';
export * from './lambda.js';
export { signRequest } from './sigv4.js';
