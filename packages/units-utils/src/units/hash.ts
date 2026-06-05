import { createHash } from 'node:crypto';
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

export const hash = defineUnit({
  key: 'hash',
  displayName: 'Hash text',
  category: 'utility',
  version: 1,
  inputs: z.object({
    algorithm: z.enum(['sha1', 'sha256', 'sha512', 'md5']).default('sha256'),
    input: z.string(),
    encoding: z.enum(['hex', 'base64']).default('hex'),
  }),
  outputs: z.object({ digest: z.string() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (ctx) => ({
    digest: createHash(ctx.inputs.algorithm).update(ctx.inputs.input).digest(ctx.inputs.encoding),
  }),
});
