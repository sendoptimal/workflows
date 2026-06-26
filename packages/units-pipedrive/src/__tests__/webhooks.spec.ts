import { describe, it, expect } from 'vitest';
import { dealWon, dealLost } from '../triggers.js';

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

function getFilter(def: typeof dealWon) {
  if (def.type !== 'webhook' || !def.filter)
    throw new Error('expected a webhook trigger with filter()');
  return def.filter;
}

function getVerify(def: typeof dealWon) {
  if (def.type !== 'webhook' || !def.verify)
    throw new Error('expected a webhook trigger with verify()');
  return def.verify;
}

describe('deal_won filter (status transition open → won)', () => {
  const filter = getFilter(dealWon);

  it('fires on open → won', () => {
    const payload = {
      data: { status: 'won' },
      previous: { status: 'open' },
      meta: { action: 'change', entity: 'deal' },
    };
    expect(filter({ payload, nodeInputs: {} })).toBe(true);
  });

  it('does not fire on won → won (unrelated edit of an already-won deal)', () => {
    const payload = {
      data: { status: 'won' },
      previous: { status: 'won' },
      meta: { action: 'change', entity: 'deal' },
    };
    expect(filter({ payload, nodeInputs: {} })).toBe(false);
  });

  it('does not fire when status is not won', () => {
    const payload = {
      data: { status: 'open' },
      previous: { status: 'open' },
      meta: { action: 'change', entity: 'deal' },
    };
    expect(filter({ payload, nodeInputs: {} })).toBe(false);
  });
});

describe('deal_lost filter (status transition → lost)', () => {
  const filter = getFilter(dealLost);

  it('fires on open → lost', () => {
    const payload = { data: { status: 'lost' }, previous: { status: 'open' } };
    expect(filter({ payload, nodeInputs: {} })).toBe(true);
  });

  it('does not fire on lost → lost', () => {
    const payload = { data: { status: 'lost' }, previous: { status: 'lost' } };
    expect(filter({ payload, nodeInputs: {} })).toBe(false);
  });
});

describe('verify() — HTTP Basic auth against stored signingKey', () => {
  const verify = getVerify(dealWon);
  const signingKey = 'abc123def456';
  const rawBody = new TextEncoder().encode('{}');

  it('accepts the correct Basic password', () => {
    expect(
      verify({ rawBody, headers: { authorization: basic('workflows', signingKey) }, signingKey }),
    ).toBe(true);
  });

  it('rejects a wrong password', () => {
    expect(
      verify({ rawBody, headers: { authorization: basic('workflows', 'wrong') }, signingKey }),
    ).toBe(false);
  });

  it('rejects a missing authorization header', () => {
    expect(verify({ rawBody, headers: {}, signingKey })).toBe(false);
  });

  it('rejects when no signing key was stored', () => {
    expect(
      verify({
        rawBody,
        headers: { authorization: basic('workflows', signingKey) },
        signingKey: null,
      }),
    ).toBe(false);
  });
});
