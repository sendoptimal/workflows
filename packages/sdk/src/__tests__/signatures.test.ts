import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  verifyHmacSha256,
  verifyStripeSignature,
  verifyGithubSignature,
} from '../ctx/signatures.js';
import { SignatureMismatchError, SignatureFormatError } from '../errors.js';

const secret = 'shh';
const body = '{"hello":"world"}';

describe('verifyHmacSha256', () => {
  it('accepts a valid signature', () => {
    const sig = createHmac('sha256', secret).update(body).digest('hex');
    expect(() => verifyHmacSha256({ secret, body, signature: sig })).not.toThrow();
  });

  it('rejects a tampered signature', () => {
    const sig = createHmac('sha256', secret).update(body).digest('hex');
    const bad = sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');
    expect(() => verifyHmacSha256({ secret, body, signature: bad })).toThrow(
      SignatureMismatchError,
    );
  });

  it('rejects a wrong-length signature', () => {
    expect(() => verifyHmacSha256({ secret, body, signature: 'abcd' })).toThrow(
      SignatureMismatchError,
    );
  });
});

describe('verifyStripeSignature', () => {
  it('accepts a freshly-signed payload', () => {
    const ts = '1700000000';
    const sig = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    expect(() =>
      verifyStripeSignature({
        secret,
        body,
        header: `t=${ts},v1=${sig}`,
        now: () => 1700000010,
      }),
    ).not.toThrow();
  });

  it('rejects timestamps outside tolerance', () => {
    const ts = '1700000000';
    const sig = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    expect(() =>
      verifyStripeSignature({
        secret,
        body,
        header: `t=${ts},v1=${sig}`,
        now: () => 1700001000,
        toleranceSeconds: 60,
      }),
    ).toThrow(SignatureMismatchError);
  });

  it('rejects malformed headers', () => {
    expect(() =>
      verifyStripeSignature({ secret, body, header: 'no_kv_pairs_here', now: () => 1700000000 }),
    ).toThrow(SignatureFormatError);
  });

  it('accepts when any v1 entry matches', () => {
    const ts = '1700000000';
    const good = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    expect(() =>
      verifyStripeSignature({
        secret,
        body,
        header: `t=${ts},v1=deadbeef,v1=${good}`,
        now: () => 1700000000,
      }),
    ).not.toThrow();
  });
});

describe('verifyGithubSignature', () => {
  it('accepts sha256=<hex>', () => {
    const hex = createHmac('sha256', secret).update(body).digest('hex');
    expect(() => verifyGithubSignature({ secret, body, header: `sha256=${hex}` })).not.toThrow();
  });

  it('rejects when the prefix is missing', () => {
    const hex = createHmac('sha256', secret).update(body).digest('hex');
    expect(() => verifyGithubSignature({ secret, body, header: hex })).toThrow(
      SignatureFormatError,
    );
  });
});
