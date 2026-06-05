import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

export const base64Encode = defineUnit({
  key: 'base64_encode',
  displayName: 'Base64 encode',
  category: 'utility',
  version: 1,
  inputs: z.object({ input: z.string() }),
  outputs: z.object({ encoded: z.string() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => ({ encoded: Buffer.from(ctx.inputs.input, 'utf8').toString('base64') }),
});

export const base64Decode = defineUnit({
  key: 'base64_decode',
  displayName: 'Base64 decode',
  category: 'utility',
  version: 1,
  inputs: z.object({ input: z.string() }),
  outputs: z.object({ decoded: z.string() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => ({ decoded: Buffer.from(ctx.inputs.input, 'base64').toString('utf8') }),
});
