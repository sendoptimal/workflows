import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { defineUnit } from '@ncb/sdk';

export const uuid = defineUnit({
  key: 'uuid',
  displayName: 'Generate UUID',
  category: 'utility',
  version: 1,
  inputs: z.object({}),
  outputs: z.object({ id: z.string().uuid() }),
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async () => ({ id: randomUUID() }),
});
