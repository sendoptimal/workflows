import { describe, expect, it } from 'vitest';
import pack from '../index.js';
import { flodeskUnits } from '../units.js';
import { flodeskTriggers } from '../triggers.js';

describe('units-flodesk pack', () => {
  it('declares the Flodesk pack with API-key auth', () => {
    expect(pack.key).toBe('flodesk');
    expect(pack.authSchemes?.[0]?.key).toBe('apiKey');
  });

  it('covers the Zapier action + search surface', () => {
    const keys = flodeskUnits.map((u) => u.key);
    for (const k of [
      'create_or_update_subscriber',
      'find_subscriber',
      'unsubscribe_subscriber',
      'add_subscriber_to_segments',
      'remove_subscriber_from_segments',
      'add_subscriber_to_workflow',
      'remove_subscriber_from_workflow',
      'send_api_request',
    ]) {
      expect(keys).toContain(k);
    }
  });

  it('exposes the three Flodesk webhook triggers', () => {
    expect(flodeskTriggers.map((t) => t.key)).toEqual([
      'subscriber_created',
      'subscriber_added_to_segment',
      'subscriber_unsubscribed',
    ]);
    for (const t of flodeskTriggers) expect(t.type).toBe('webhook');
  });

  it('uses unique unit keys', () => {
    const keys = flodeskUnits.map((u) => u.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
