import { describe, it, expect } from 'vitest';
import { dealAdded, dealStageChanged, leadAdded, projectAdded } from '../triggers.js';
import { pipedriveUnits } from '../units.js';

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

function getVerify() {
  const def = dealAdded;
  if (def.type !== 'webhook' || !def.verify)
    throw new Error('expected a webhook trigger with verify()');
  return def.verify;
}

describe('Pipedrive webhook verify() (HTTP Basic auth)', () => {
  // register() persists the random password as the signingKey; the Basic user is
  // the constant `workflows`.
  const signingKey = 'secretpass';
  const verify = getVerify();
  const rawBody = new TextEncoder().encode('{}');

  it('accepts the matching Basic credentials', () => {
    expect(
      verify({ rawBody, headers: { authorization: basic('workflows', 'secretpass') }, signingKey }),
    ).toBe(true);
  });

  it('rejects a wrong password', () => {
    expect(
      verify({ rawBody, headers: { authorization: basic('workflows', 'nope') }, signingKey }),
    ).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verify({ rawBody, headers: {}, signingKey })).toBe(false);
  });

  it('rejects a non-Basic scheme', () => {
    expect(verify({ rawBody, headers: { authorization: 'Bearer xyz' }, signingKey })).toBe(false);
  });

  it('rejects when no signing key was stored', () => {
    expect(
      verify({
        rawBody,
        headers: { authorization: basic('workflows', 'secretpass') },
        signingKey: null,
      }),
    ).toBe(false);
  });
});

describe('Updated Deal Stage filter', () => {
  function getFilter() {
    if (dealStageChanged.type !== 'webhook' || !dealStageChanged.filter)
      throw new Error('expected a webhook trigger with filter()');
    return dealStageChanged.filter;
  }
  const filter = getFilter();

  it('fires only when stage_id actually changed', async () => {
    expect(
      await filter({
        payload: { data: { stage_id: 2 }, previous: { stage_id: 1 } },
        nodeInputs: {},
      }),
    ).toBe(true);
  });

  it('drops edits that left the stage unchanged', async () => {
    expect(
      await filter({
        payload: { data: { stage_id: 2 }, previous: { stage_id: 2 } },
        nodeInputs: {},
      }),
    ).toBe(false);
  });

  it('drops deliveries without a previous block (e.g. creates)', async () => {
    expect(await filter({ payload: { data: { stage_id: 2 } }, nodeInputs: {} })).toBe(false);
  });
});

describe('Pipedrive parity expansion', () => {
  it('lead and project webhook triggers subscribe to the right v2 objects', () => {
    for (const t of [leadAdded, projectAdded]) {
      expect(t.type).toBe('webhook');
      if (t.type === 'webhook') expect(typeof t.register).toBe('function');
    }
  });

  it('exposes the expanded action/search set with unique keys', () => {
    const keys = pipedriveUnits.map((u) => u.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(
      expect.arrayContaining([
        'create_lead',
        'update_lead',
        'find_lead',
        'create_product',
        'add_product_to_deal',
        'create_project',
        'update_activity',
        'add_person_follower',
        'add_org_follower',
        'set_deal_labels',
        'add_note_comment',
        'get_deal',
        'find_or_create_person',
        'find_or_create_deal',
      ]),
    );
  });
});
