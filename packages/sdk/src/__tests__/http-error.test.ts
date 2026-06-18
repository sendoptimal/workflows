import { describe, it, expect } from 'vitest';
import { assertOk, extractApiErrorMessage } from '../ctx/http-error.js';
import type { SafeFetchResponse } from '../ctx/fetch.js';

function res(status: number, body: string): SafeFetchResponse {
  return {
    status,
    headers: {},
    text: () => Promise.resolve(body),
    json: <T = unknown>() => Promise.resolve(JSON.parse(body) as T),
    bytes: () => Promise.resolve(new Uint8Array()),
  };
}

describe('extractApiErrorMessage', () => {
  it('reads { message } (Mailgun-style)', () => {
    expect(extractApiErrorMessage('{"message":"Domain not found"}')).toBe('Domain not found');
  });

  it('reads { error: { message } } (Meta/Stripe-style)', () => {
    expect(extractApiErrorMessage('{"error":{"message":"Invalid token"}}')).toBe('Invalid token');
  });

  it('merges Meta error_user_msg into the message', () => {
    const body = '{"error":{"message":"(#100) bad param","error_user_msg":"Pick a valid page"}}';
    expect(extractApiErrorMessage(body)).toBe('(#100) bad param — Pick a valid page');
  });

  it('reads { error: "..." } string form', () => {
    expect(extractApiErrorMessage('{"error":"nope"}')).toBe('nope');
  });

  it('reads OAuth { error_description }', () => {
    expect(extractApiErrorMessage('{"error_description":"expired"}')).toBe('expired');
  });

  it('joins { errors: [...] }', () => {
    expect(extractApiErrorMessage('{"errors":[{"message":"a"},{"message":"b"}]}')).toBe('a; b');
  });

  it('falls back to raw text (truncated) for non-JSON', () => {
    expect(extractApiErrorMessage('  Bad Gateway  ')).toBe('Bad Gateway');
  });
});

describe('assertOk', () => {
  it('returns the response unchanged on 2xx', async () => {
    const r = res(200, '{"ok":true}');
    await expect(assertOk(r, { provider: 'Mailgun' })).resolves.toBe(r);
  });

  it('throws a message naming provider, status, and provider error text', async () => {
    const r = res(400, '{"message":"missing from"}');
    await expect(assertOk(r, { provider: 'Mailgun', action: 'send email' })).rejects.toThrow(
      'Mailgun send email failed (HTTP 400): missing from',
    );
  });

  it('appends a hint when provided', async () => {
    const r = res(401, 'unauthorized');
    await expect(
      assertOk(r, { provider: 'Mailgun', hint: () => 'set Region = EU' }),
    ).rejects.toThrow('Mailgun failed (HTTP 401): unauthorized — set Region = EU');
  });
});
