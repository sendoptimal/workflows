/**
 * Connection service — owns encryption of credential blobs and the
 * `connections` + `connection_versions` write path. Decryption is read-only
 * and used by the worker right before a step runs.
 *
 * Tenant context is the caller's responsibility (these run inside
 * `withTenantTx`).
 */
import { encryptJson, decryptJson, type KekProvider } from '@ncb/crypto';
import type { Tx } from '@ncb/db';

export interface OAuth2CredentialPayload {
  /** Always the literal `'oauth2'`. */
  kind: 'oauth2';
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  scope: string | null;
  /** Provider-issued raw fields kept verbatim for unit-side use. */
  raw: Record<string, unknown>;
}

export interface ApiKeyCredentialPayload {
  kind: 'apikey';
  /** Whatever fields the pack's auth scheme declared (e.g. `{ apiKey: '...' }`). */
  fields: Record<string, unknown>;
}

export interface BasicAuthCredentialPayload {
  kind: 'basic';
  fields: Record<string, unknown>;
}

export interface CustomHeaderCredentialPayload {
  kind: 'custom-header';
  fields: Record<string, unknown>;
}

export interface HmacCredentialPayload {
  kind: 'hmac';
  fields: Record<string, unknown>;
}

export interface Sigv4CredentialPayload {
  kind: 'sigv4';
  fields: Record<string, unknown>;
}

export type CredentialPayload =
  | OAuth2CredentialPayload
  | ApiKeyCredentialPayload
  | BasicAuthCredentialPayload
  | CustomHeaderCredentialPayload
  | HmacCredentialPayload
  | Sigv4CredentialPayload;

export interface UpsertConnectionInput {
  orgId: string;
  projectId: string;
  env: 'test' | 'live';
  packKey: string;
  authType: 'oauth2' | 'apikey' | 'basic' | 'custom-header' | 'hmac' | 'sigv4';
  name: string;
  payload: CredentialPayload;
  createdBy?: string;
  /** Optional connection metadata stored as JSON. */
  metadata?: Record<string, unknown>;
}

export async function upsertConnection(
  tx: Tx,
  kek: KekProvider,
  input: UpsertConnectionInput,
): Promise<{ id: string; version: number }> {
  const blob = encryptJson(input.payload, kek);
  const credentialBytes = new Uint8Array(blob.bytes);
  const existing = await tx.connection.findFirst({
    where: {
      orgId: input.orgId,
      projectId: input.projectId,
      env: input.env,
      packKey: input.packKey,
      name: input.name,
    },
    select: {
      id: true,
      versions: { select: { version: true }, orderBy: { version: 'desc' }, take: 1 },
    },
  });
  if (existing) {
    const nextVersion = (existing.versions[0]?.version ?? 0) + 1;
    await tx.connection.update({
      where: { id: existing.id },
      data: {
        credential: credentialBytes,
        kekVersion: blob.kekVersion,
        status: 'active',
        metadata: (input.metadata ?? {}) as never,
      },
    });
    await tx.connectionVersion.create({
      data: {
        orgId: input.orgId,
        connectionId: existing.id,
        version: nextVersion,
        credential: credentialBytes,
        kekVersion: blob.kekVersion,
      },
    });
    return { id: existing.id, version: nextVersion };
  }
  const created = await tx.connection.create({
    data: {
      orgId: input.orgId,
      projectId: input.projectId,
      env: input.env,
      packKey: input.packKey,
      authType: input.authType,
      name: input.name,
      credential: credentialBytes,
      kekVersion: blob.kekVersion,
      metadata: (input.metadata ?? {}) as never,
      createdBy: input.createdBy,
    },
    select: { id: true },
  });
  await tx.connectionVersion.create({
    data: {
      orgId: input.orgId,
      connectionId: created.id,
      version: 1,
      credential: credentialBytes,
      kekVersion: blob.kekVersion,
    },
  });
  return { id: created.id, version: 1 };
}

export async function loadConnectionCredential(
  tx: Tx,
  kek: KekProvider,
  connectionId: string,
): Promise<CredentialPayload | null> {
  const row = await tx.connection.findUnique({
    where: { id: connectionId },
    select: { credential: true },
  });
  if (!row) return null;
  return decryptJson<CredentialPayload>(row.credential, kek);
}
