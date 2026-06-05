import { describe, it, expect } from 'vitest';
import type { LoadOptionsFn, SafeFetchResponse } from '@ncb/sdk';
import { createDeal } from '../units.js';

function fakeFetch(json: unknown): SafeFetchResponse {
  return {
    status: 200,
    headers: {},
    text: () => Promise.resolve(JSON.stringify(json)),
    json: <T>() => Promise.resolve(json as T),
    bytes: () => Promise.resolve(new Uint8Array()),
  };
}

describe('Pipedrive createDeal loadOptions.pipeline_id', () => {
  it('maps the pipelines API response to {label,value} options', async () => {
    const loader = createDeal.loadOptions?.pipeline_id as LoadOptionsFn | undefined;
    expect(loader).toBeTypeOf('function');
    const options = await loader!({
      connection: { accessToken: 'tok' },
      dependsOn: {},
      fetch: () =>
        Promise.resolve(
          fakeFetch({
            data: [
              { id: 1, name: 'Sales' },
              { id: 2, name: 'Onboarding' },
            ],
          }),
        ),
    });
    expect(options).toEqual([
      { label: 'Sales', value: 1 },
      { label: 'Onboarding', value: 2 },
    ]);
  });
});
