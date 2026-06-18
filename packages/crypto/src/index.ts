/**
 * Envelope encryption for credential blobs.
 *
 * Layout matches what eventually gets stored in `Connection.credential`:
 *
 *     magic(4) | version(1) | kekVersion(2 BE) | iv(12) | tag(16) | ciphertext(n)
 *
 * Magic is `NCB1` so a misuse against unrelated bytes is easy to detect.
 * Version 1 = direct AES-256-GCM under the KEK (no DEK wrap step yet). When
 * KMS lands, version 2 will introduce a wrapped DEK between the header and
 * the ciphertext while keeping older blobs decryptable.
 *
 * The KEK is a 32-byte symmetric secret loaded from the environment in dev
 * (`NCB_KEK`, base64); in production the loader should swap to AWS KMS.
 * `KekProvider` is the seam.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { NcbError } from '@ncb/shared';

const MAGIC = Buffer.from('NCB1', 'utf8');
const VERSION_V1 = 1;
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;

export class CryptoError extends NcbError {
  constructor(message: string) {
    super(message, 'CRYPTO_ERROR');
  }
}

export interface KekProvider {
  /** Active wrapping key version. Stored alongside the ciphertext. */
  activeVersion(): number;
  /** Resolve the 32-byte KEK for the given version (sync — keys are cached). */
  keyForVersion(version: number): Buffer;
}

export interface EnvelopeBlob {
  version: number;
  kekVersion: number;
  bytes: Buffer;
}

export function generateKek(): Buffer {
  return randomBytes(KEY_LEN);
}

export function kekFromBase64(b64: string): Buffer {
  const buf = Buffer.from(b64, 'base64');
  if (buf.length !== KEY_LEN) {
    throw new CryptoError(
      `KEK must decode to exactly ${String(KEY_LEN)} bytes, got ${String(buf.length)}`,
    );
  }
  return buf;
}

/**
 * Single-KEK provider — what dev/test use. Production swaps for a KMS-backed
 * provider that resolves versioned keys via DescribeKey.
 */
export function staticKekProvider(kek: Buffer, version = 1): KekProvider {
  if (kek.length !== KEY_LEN) {
    throw new CryptoError(`KEK must be ${String(KEY_LEN)} bytes`);
  }
  const v = version;
  return {
    activeVersion: () => v,
    keyForVersion: (asked) => {
      if (asked !== v) {
        throw new CryptoError(`No KEK for version ${String(asked)} (active=${String(v)})`);
      }
      return kek;
    },
  };
}

/**
 * Load the dev KEK from `NCB_KEK` (base64). Returns null if unset so callers
 * can decide whether to fail or fall back to a generated ephemeral key (tests).
 */
export function loadKekFromEnv(envName = 'NCB_KEK'): Buffer | null {
  const raw = process.env[envName];
  if (!raw) return null;
  return kekFromBase64(raw);
}

export function encrypt(plaintext: Buffer, kek: KekProvider): EnvelopeBlob {
  const version = kek.activeVersion();
  const key = kek.keyForVersion(version);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const header = Buffer.alloc(MAGIC.length + 1 + 2);
  MAGIC.copy(header, 0);
  header.writeUInt8(VERSION_V1, MAGIC.length);
  header.writeUInt16BE(version, MAGIC.length + 1);
  return {
    version: VERSION_V1,
    kekVersion: version,
    bytes: Buffer.concat([header, iv, tag, ct]),
  };
}

export function decrypt(blobInput: Uint8Array, kek: KekProvider): Buffer {
  // Prisma 7 returns `Bytes` columns as Uint8Array (not Node Buffer), so
  // normalise before using Buffer-only methods (.equals/.readUInt8/…).
  const blob = Buffer.isBuffer(blobInput) ? blobInput : Buffer.from(blobInput);
  const headerLen = MAGIC.length + 1 + 2;
  if (blob.length < headerLen + IV_LEN + TAG_LEN) {
    throw new CryptoError('Blob too short');
  }
  if (!blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new CryptoError('Bad magic');
  }
  const version = blob.readUInt8(MAGIC.length);
  if (version !== VERSION_V1) {
    throw new CryptoError(`Unsupported blob version ${String(version)}`);
  }
  const kekVersion = blob.readUInt16BE(MAGIC.length + 1);
  const key = kek.keyForVersion(kekVersion);
  const iv = blob.subarray(headerLen, headerLen + IV_LEN);
  const tag = blob.subarray(headerLen + IV_LEN, headerLen + IV_LEN + TAG_LEN);
  const ct = blob.subarray(headerLen + IV_LEN + TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch (err) {
    throw new CryptoError(`Decryption failed: ${(err as Error).message}`);
  }
}

/** Convenience: encrypt a JSON-serialisable value. */
export function encryptJson(value: unknown, kek: KekProvider): EnvelopeBlob {
  return encrypt(Buffer.from(JSON.stringify(value), 'utf8'), kek);
}

/** Convenience: decrypt a blob and parse as JSON. */
export function decryptJson<T = unknown>(blob: Uint8Array, kek: KekProvider): T {
  const buf = decrypt(blob, kek);
  return JSON.parse(buf.toString('utf8')) as T;
}
