import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  createRefEvent,
  issueEvent,
  pushEvent,
  pullRequestEvent,
  statusEvent,
  forkEvent,
  githubTriggers,
} from '../triggers.js';
import { githubPollingTriggers, newRepository, newOrganization } from '../polling.js';
import { githubUnits } from '../units.js';

function ghSig(secret: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

function getVerify() {
  if (pushEvent.type !== 'webhook' || !pushEvent.verify)
    throw new Error('expected webhook verify()');
  return pushEvent.verify;
}

describe('GitHub webhook verify()', () => {
  const secret = 'a'.repeat(64);
  const body = JSON.stringify({ ref: 'refs/heads/main', after: 'abc123' });
  const verify = getVerify();

  it('accepts a correctly signed payload', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'x-hub-signature-256': ghSig(secret, body) },
        signingKey: secret,
      }),
    ).toBe(true);
  });

  it('rejects a tampered body', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(`${body} tampered`),
        headers: { 'x-hub-signature-256': ghSig(secret, body) },
        signingKey: secret,
      }),
    ).toBe(false);
  });

  it('rejects a missing signature header', () => {
    expect(
      verify({ rawBody: new TextEncoder().encode(body), headers: {}, signingKey: secret }),
    ).toBe(false);
  });

  it('rejects when no signing key is stored', () => {
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'x-hub-signature-256': ghSig(secret, body) },
        signingKey: null,
      }),
    ).toBe(false);
  });

  it('ignores the legacy sha1 header (only 256 accepted)', () => {
    const sha1 = 'sha1=' + createHmac('sha1', secret).update(body).digest('hex');
    expect(
      verify({
        rawBody: new TextEncoder().encode(body),
        headers: { 'x-hub-signature': sha1 },
        signingKey: secret,
      }),
    ).toBe(false);
  });
});

describe('GitHub action filter()', () => {
  it('issue trigger has a filter that matches the configured action', async () => {
    if (issueEvent.type !== 'webhook' || !issueEvent.filter) throw new Error('expected filter()');
    const filter = issueEvent.filter;
    expect(await filter({ payload: { action: 'opened' }, nodeInputs: { action: 'opened' } })).toBe(
      true,
    );
    expect(await filter({ payload: { action: 'closed' }, nodeInputs: { action: 'opened' } })).toBe(
      false,
    );
    // No action configured → accept all.
    expect(await filter({ payload: { action: 'closed' }, nodeInputs: {} })).toBe(true);
  });

  it('push trigger has no filter (no action sub-types)', () => {
    if (pushEvent.type !== 'webhook') throw new Error('expected webhook');
    expect(pushEvent.filter).toBeUndefined();
  });

  it('fork trigger has no filter (no sub-types)', () => {
    if (forkEvent.type !== 'webhook') throw new Error('expected webhook');
    expect(forkEvent.filter).toBeUndefined();
  });

  it('create trigger filters on ref_type, not action', async () => {
    if (createRefEvent.type !== 'webhook' || !createRefEvent.filter)
      throw new Error('expected filter()');
    const filter = createRefEvent.filter;
    // The create payload has no `action`; it carries `ref_type`.
    expect(
      await filter({ payload: { ref_type: 'branch' }, nodeInputs: { ref_type: 'branch' } }),
    ).toBe(true);
    expect(await filter({ payload: { ref_type: 'tag' }, nodeInputs: { ref_type: 'branch' } })).toBe(
      false,
    );
    expect(await filter({ payload: { ref_type: 'tag' }, nodeInputs: {} })).toBe(true);
  });

  it('status trigger filters on state', async () => {
    if (statusEvent.type !== 'webhook' || !statusEvent.filter) throw new Error('expected filter()');
    const filter = statusEvent.filter;
    expect(await filter({ payload: { state: 'success' }, nodeInputs: { state: 'success' } })).toBe(
      true,
    );
    expect(await filter({ payload: { state: 'failure' }, nodeInputs: { state: 'success' } })).toBe(
      false,
    );
  });
});

describe('GitHub dedupeKey()', () => {
  function getDedupe() {
    if (pullRequestEvent.type !== 'webhook' || !pullRequestEvent.dedupeKey)
      throw new Error('expected dedupeKey()');
    return pullRequestEvent.dedupeKey;
  }
  const dedupeKey = getDedupe();

  it('combines action + entity id (stable across redeliveries)', () => {
    const payload = { action: 'opened', pull_request: { id: 99 } };
    expect(dedupeKey(payload)).toBe('opened:99');
    expect(dedupeKey(payload)).toBe('opened:99');
  });

  it('uses push `after` sha when present', () => {
    expect(dedupeKey({ after: 'deadbeef' })).toBe(':deadbeef');
  });

  it('keys create/delete events by ref_type:ref', () => {
    expect(dedupeKey({ ref_type: 'branch', ref: 'feature/x' })).toBe(':branch:feature/x');
  });

  it('keys label / milestone / fork events by their entity id', () => {
    expect(dedupeKey({ action: 'created', label: { id: 7 } })).toBe('created:7');
    expect(dedupeKey({ action: 'closed', milestone: { id: 3 } })).toBe('closed:3');
    expect(dedupeKey({ forkee: { id: 42 } })).toBe(':42');
  });

  it('keys status events by commit sha', () => {
    expect(dedupeKey({ state: 'success', sha: 'cafef00d' })).toBe(':cafef00d');
  });

  it('returns null when no id can be derived', () => {
    expect(dedupeKey({ action: 'opened' })).toBeNull();
    expect(dedupeKey(null)).toBeNull();
  });
});

describe('GitHub pack registry', () => {
  it('exposes 20 webhook triggers with unique keys', () => {
    expect(githubTriggers).toHaveLength(20);
    const keys = githubTriggers.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('exposes 4 account-level polling triggers (the events that cannot use per-repo webhooks)', () => {
    expect(githubPollingTriggers).toHaveLength(4);
    for (const t of githubPollingTriggers) expect(t.type).toBe('polling');
    const keys = githubPollingTriggers.map((t) => t.key);
    expect(keys).toEqual(['new_repository', 'new_notification', 'new_gist', 'new_organization']);
  });

  it('webhook and polling trigger keys do not collide', () => {
    const all = [...githubTriggers, ...githubPollingTriggers].map((t) => t.key);
    expect(new Set(all).size).toBe(all.length);
  });

  it('polling triggers derive a stable dedupeKey from their entity id', () => {
    if (newRepository.type !== 'polling' || newOrganization.type !== 'polling')
      throw new Error('expected polling triggers');
    expect(newRepository.dedupeKey({ id: 123, full_name: 'me/x', created_at: '2026-01-01' })).toBe(
      '123',
    );
    expect(newOrganization.dedupeKey({ id: 9, login: 'acme' })).toBe('9');
  });

  it('exposes the full action + search unit set with unique keys', () => {
    const keys = githubUnits.map((u) => u.key);
    expect(new Set(keys).size).toBe(keys.length);
    // A few representative additions from the Zapier-parity expansion.
    expect(keys).toEqual(
      expect.arrayContaining([
        'update_issue',
        'merge_pull_request',
        'create_or_update_file',
        'create_branch',
        'find_issue',
        'find_or_create_issue',
        'find_user',
      ]),
    );
  });
});

describe('GitHub triggers are isolated webhooks', () => {
  it('declare register/unregister and no connection scope', () => {
    expect(pushEvent.type).toBe('webhook');
    if (pushEvent.type !== 'webhook') return;
    expect(pushEvent.webhookScope).toBeUndefined(); // isolated (default)
    expect(typeof pushEvent.register).toBe('function');
    expect(typeof pushEvent.unregister).toBe('function');
  });
});
