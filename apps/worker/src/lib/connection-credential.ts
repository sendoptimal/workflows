/**
 * Loads and decrypts a connection credential. Mirrors the API's
 * `loadConnectionCredential` but lives in the worker so it can be
 * imported without cross-app dependency.
 */
import { decryptJson, type KekProvider } from '@ncb/crypto';

export interface OAuth2CredentialPayload {
  kind: 'oauth2';
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  scope: string | null;
  raw: Record<string, unknown>;
}

export interface ApiKeyCredentialPayload {
  kind: 'apikey';
  fields: Record<string, unknown>;
}

export type CredentialPayload =
  | OAuth2CredentialPayload
  | ApiKeyCredentialPayload
  | { kind: string; fields: Record<string, unknown> };

export async function loadConnectionCredential(
  db: {
    connection: {
      findUnique: (args: {
        where: { id: string };
        select: { credential: boolean };
      }) => Promise<{ credential: unknown } | null>;
    };
  },
  kek: KekProvider,
  connectionId: string,
): Promise<CredentialPayload | null> {
  const row = await db.connection.findUnique({
    where: { id: connectionId },
    select: { credential: true },
  });
  if (!row) return null;
  return decryptJson<CredentialPayload>(row.credential as Buffer, kek);
}
