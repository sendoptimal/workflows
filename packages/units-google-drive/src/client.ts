/**
 * Shared Google Drive HTTP helpers used by units, triggers and loadOptions.
 *
 * Drive splits its surface across two hosts: the metadata/JSON API lives at
 * `…/drive/v3` (DRIVE) and binary uploads at `…/upload/drive/v3` (UPLOAD). All
 * list/get calls add `supportsAllDrives` / `includeItemsFromAllDrives` so files
 * on Shared Drives are visible, and every failed response is routed through
 * `assertOk` so the user sees Drive's own error text (with a scope-reconnect
 * hint) instead of a generic failure.
 */
import { assertOk, getAccessToken } from '@ncb/sdk';
import type { AssertOkOptions, LoadOptionsContext, OptionItem, SafeFetch } from '@ncb/sdk';

export const DRIVE = 'https://www.googleapis.com/drive/v3';
export const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

/** Default file fields requested when returning a file resource. */
export const FILE_FIELDS =
  'id,name,mimeType,createdTime,modifiedTime,webViewLink,webContentLink,iconLink,parents,size,trashed,starred,description,shortcutDetails';

/** Query params that make Drive calls work across Shared Drives too. */
export const ALL_DRIVES = { supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' } as const;

export function authHeader(connection: unknown): Record<string, string> {
  return { Authorization: `Bearer ${getAccessToken(connection)}` };
}

export function jsonHeader(connection: unknown): Record<string, string> {
  return { ...authHeader(connection), 'Content-Type': 'application/json' };
}

/** Reconnect guidance appended to Drive error messages (see assertOk). */
export const driveHint: NonNullable<AssertOkOptions['hint']> = (status) => {
  if (status === 401 || status === 403) {
    return 'your Google token may be expired or missing the Drive scope — disconnect and reconnect your Google Drive account';
  }
  return undefined;
};

export async function driveGet<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  action: string,
): Promise<T> {
  const res = await fetch(url, { headers: authHeader(connection) });
  await assertOk(res, { provider: 'Google Drive', action, hint: driveHint });
  return res.json<T>();
}

export async function driveSend<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  body: unknown,
  action: string,
): Promise<T | null> {
  const res = await fetch(url, {
    method,
    headers: jsonHeader(connection),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await assertOk(res, { provider: 'Google Drive', action, hint: driveHint });
  // files.delete returns 204 with no body.
  if (res.status === 204) return null;
  return res.json<T>();
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  [k: string]: unknown;
}

/** Build a `files.list?…` URL with the all-drives params merged in. */
export function listUrl(params: Record<string, string>): string {
  const merged = new URLSearchParams({ ...ALL_DRIVES, ...params });
  return `${DRIVE}/files?${merged.toString()}`;
}

/** Escape a value for use inside a Drive query string literal. */
export function escapeQ(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

// ─── loadOptions ──────────────────────────────────────────────────────────

const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** Folder dropdown — all (non-trashed) folders the user can see. */
export async function loadFolders(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const body = await driveGet<{ files?: DriveFile[] }>(
    ctx.fetch,
    ctx.connection,
    listUrl({
      q: `mimeType='${FOLDER_MIME}' and trashed=false`,
      fields: 'files(id,name)',
      pageSize: '200',
      orderBy: 'name',
    }),
    'list folders',
  );
  return (body.files ?? []).map((f) => ({ label: f.name, value: f.id }));
}

/** File dropdown — non-folder, non-trashed files. */
export async function loadFiles(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const body = await driveGet<{ files?: DriveFile[] }>(
    ctx.fetch,
    ctx.connection,
    listUrl({
      q: `mimeType!='${FOLDER_MIME}' and trashed=false`,
      fields: 'files(id,name)',
      pageSize: '200',
      orderBy: 'modifiedTime desc',
    }),
    'list files',
  );
  return (body.files ?? []).map((f) => ({ label: f.name, value: f.id }));
}

/** Any item (file or folder) dropdown — for id-based metadata actions. */
export async function loadAnyItems(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const body = await driveGet<{ files?: DriveFile[] }>(
    ctx.fetch,
    ctx.connection,
    listUrl({
      q: 'trashed=false',
      fields: 'files(id,name,mimeType)',
      pageSize: '200',
      orderBy: 'modifiedTime desc',
    }),
    'list items',
  );
  return (body.files ?? []).map((f) => ({
    label: f.mimeType === FOLDER_MIME ? `📁 ${f.name}` : f.name,
    value: f.id,
  }));
}
