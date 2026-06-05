import { describe, expect, it } from 'vitest';
import {
  CryptoError,
  decrypt,
  decryptJson,
  encrypt,
  encryptJson,
  generateKek,
  kekFromBase64,
  staticKekProvider,
} from '../index.js';

describe('crypto envelope', () => {
  const kek = staticKekProvider(generateKek(), 1);

  it('roundtrips a buffer', () => {
    const pt = Buffer.from('hello world', 'utf8');
    const blob = encrypt(pt, kek);
    expect(blob.bytes.subarray(0, 4).toString('utf8')).toBe('NCB1');
    expect(blob.version).toBe(1);
    expect(blob.kekVersion).toBe(1);
    const out = decrypt(blob.bytes, kek);
    expect(out.equals(pt)).toBe(true);
  });

  it('roundtrips JSON', () => {
    const v = { token: 'abc', exp: 123, scopes: ['read', 'write'] };
    const blob = encryptJson(v, kek);
    expect(decryptJson(blob.bytes, kek)).toEqual(v);
  });

  it('decrypts a plain Uint8Array blob (as Prisma 7 returns Bytes columns)', () => {
    const v = { kind: 'oauth2', accessToken: 'tok-123' };
    const blob = encryptJson(v, kek);
    // Simulate what comes back from the DB: a plain Uint8Array, NOT a Buffer.
    const asUint8 = new Uint8Array(blob.bytes);
    expect(Buffer.isBuffer(asUint8)).toBe(false);
    expect(decryptJson(asUint8, kek)).toEqual(v);
  });

  it('produces different ciphertexts for the same plaintext (random IV)', () => {
    const pt = Buffer.from('same input');
    const a = encrypt(pt, kek);
    const b = encrypt(pt, kek);
    expect(a.bytes.equals(b.bytes)).toBe(false);
  });

  it('fails closed on tampered ciphertext', () => {
    const blob = encrypt(Buffer.from('hi'), kek);
    const last = blob.bytes.length - 1;
    blob.bytes[last] = (blob.bytes[last] ?? 0) ^ 0xff;
    expect(() => decrypt(blob.bytes, kek)).toThrow(CryptoError);
  });

  it('fails closed on bad magic', () => {
    const blob = encrypt(Buffer.from('hi'), kek);
    blob.bytes[0] = 0x00;
    expect(() => decrypt(blob.bytes, kek)).toThrow(/Bad magic/);
  });

  it('rejects KEKs that are not exactly 32 bytes', () => {
    expect(() => staticKekProvider(Buffer.alloc(16))).toThrow(/32 bytes/);
    expect(() => kekFromBase64(Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });

  it('fails decrypt when the requested KEK version is unknown', () => {
    const blob = encrypt(Buffer.from('hi'), staticKekProvider(generateKek(), 1));
    const wrong = staticKekProvider(generateKek(), 2);
    expect(() => decrypt(blob.bytes, wrong)).toThrow(/No KEK for version 1/);
  });

  it('fails decrypt when the KEK itself is wrong', () => {
    const blob = encrypt(Buffer.from('hi'), staticKekProvider(generateKek(), 1));
    const wrong = staticKekProvider(generateKek(), 1);
    expect(() => decrypt(blob.bytes, wrong)).toThrow(CryptoError);
  });
});
