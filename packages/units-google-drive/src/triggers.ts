/**
 * Google Drive polling triggers.
 *
 * Why polling (not webhooks): Drive's push notifications (files.watch) need a
 * per-channel registration that expires and must be renewed, and deliver to a
 * single app-level callback — a poor fit for the per-trigger /hooks/<publicId>
 * model. Polling reuses the existing poller with no such limits.
 *
 * Cursor: each poll fetches the most-recent N files for the query (ordered by
 * created or modified time DESC) and keeps a numeric epoch-ms watermark. The
 * first poll baselines (emits nothing, no backfill flood); later polls emit only
 * items newer than the watermark, oldest-first. dedupeKey is the file id (plus
 * the modified stamp for Updated File, so each edit fires once).
 */
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult } from '@ncb/sdk';
import { driveGet, escapeQ, listUrl, loadFolders } from './client.js';

const fileSampleSchema = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  createdTime: z.string().optional(),
  modifiedTime: z.string().optional(),
  webViewLink: z.string().optional(),
  parents: z.array(z.string()).optional(),
  size: z.string().optional(),
});
type FileSample = z.infer<typeof fileSampleSchema>;

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const POLL_FIELDS = 'files(id,name,mimeType,createdTime,modifiedTime,webViewLink,parents,size)';

/** Parse an RFC3339 timestamp to epoch ms; non-parseable → 0. */
function ms(value: string | undefined): number {
  if (!value) return 0;
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

async function fetchFiles(
  ctx: { connection: unknown; fetch: PollContext['fetch'] },
  q: string,
  orderBy: 'createdTime desc' | 'modifiedTime desc',
  pageSize: number,
): Promise<FileSample[]> {
  const body = await driveGet<{ files?: FileSample[] }>(
    ctx.fetch,
    ctx.connection,
    listUrl({ q, fields: POLL_FIELDS, orderBy, pageSize: String(pageSize) }),
    'poll files',
  );
  return body.files ?? [];
}

/** Generic timestamp-watermark poll, shared by all file triggers. */
async function pollByTime(
  ctx: PollContext,
  q: string,
  field: 'createdTime' | 'modifiedTime',
): Promise<PollResult<FileSample>> {
  const orderBy = field === 'createdTime' ? 'createdTime desc' : 'modifiedTime desc';
  const files = await fetchFiles(ctx, q, orderBy, 100);
  const stamp = (f: FileSample) => ms(field === 'createdTime' ? f.createdTime : f.modifiedTime);
  const maxStamp = files.reduce((m, f) => Math.max(m, stamp(f)), 0);
  if (ctx.cursor === null) return { items: [], nextCursor: String(maxStamp) };
  const cursorMs = Number(ctx.cursor) || 0;
  const fresh = files.filter((f) => stamp(f) > cursorMs).sort((a, b) => stamp(a) - stamp(b));
  return { items: fresh, nextCursor: String(Math.max(cursorMs, maxStamp)) };
}

export const newFile = defineTrigger<typeof fileSampleSchema>({
  key: 'new_file',
  displayName: 'New File',
  description: 'Fires when a new file is added anywhere in your Drive.',
  iconUrl: 'https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_48dp.png',
  type: 'polling',
  sampleSchema: fileSampleSchema,
  inputs: z.object({}),
  dedupeKey: (f) => f.id,
  poll: (ctx) => pollByTime(ctx, `trashed=false and mimeType!='${FOLDER_MIME}'`, 'createdTime'),
  fetchSamples: (ctx) =>
    fetchFiles(ctx, `trashed=false and mimeType!='${FOLDER_MIME}'`, 'createdTime desc', 3),
});

export const newFileInFolder = defineTrigger<typeof fileSampleSchema>({
  key: 'new_file_in_folder',
  displayName: 'New File in Folder',
  description: 'Fires when a new file is added to a specific folder.',
  iconUrl: 'https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_48dp.png',
  type: 'polling',
  sampleSchema: fileSampleSchema,
  inputs: z.object({
    folderId: z.string().meta({ title: 'Folder', description: 'The folder to watch.' }),
  }),
  loadOptions: { folderId: loadFolders },
  dedupeKey: (f) => f.id,
  poll: (ctx) => {
    const folderId = typeof ctx.nodeInputs.folderId === 'string' ? ctx.nodeInputs.folderId : '';
    if (!folderId) return Promise.resolve({ items: [], nextCursor: ctx.cursor });
    return pollByTime(
      ctx,
      `trashed=false and mimeType!='${FOLDER_MIME}' and '${escapeQ(folderId)}' in parents`,
      'createdTime',
    );
  },
  fetchSamples: (ctx) => {
    const folderId = typeof ctx.nodeInputs.folderId === 'string' ? ctx.nodeInputs.folderId : '';
    if (!folderId) return Promise.resolve([]);
    return fetchFiles(
      ctx,
      `trashed=false and mimeType!='${FOLDER_MIME}' and '${escapeQ(folderId)}' in parents`,
      'createdTime desc',
      3,
    );
  },
});

export const newFolder = defineTrigger<typeof fileSampleSchema>({
  key: 'new_folder',
  displayName: 'New Folder',
  description: 'Fires when a new folder is created.',
  iconUrl: 'https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_48dp.png',
  type: 'polling',
  sampleSchema: fileSampleSchema,
  inputs: z.object({}),
  dedupeKey: (f) => f.id,
  poll: (ctx) => pollByTime(ctx, `mimeType='${FOLDER_MIME}' and trashed=false`, 'createdTime'),
  fetchSamples: (ctx) =>
    fetchFiles(ctx, `mimeType='${FOLDER_MIME}' and trashed=false`, 'createdTime desc', 3),
});

export const updatedFile = defineTrigger<typeof fileSampleSchema>({
  key: 'updated_file',
  displayName: 'Updated File',
  description: 'Fires when a file is modified. Each distinct edit fires once.',
  iconUrl: 'https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_48dp.png',
  type: 'polling',
  sampleSchema: fileSampleSchema,
  inputs: z.object({}),
  // Include the modified stamp so re-edits of the same file fire again.
  dedupeKey: (f) => `${f.id}:${f.modifiedTime ?? ''}`,
  poll: (ctx) => pollByTime(ctx, `trashed=false and mimeType!='${FOLDER_MIME}'`, 'modifiedTime'),
  fetchSamples: (ctx) =>
    fetchFiles(ctx, `trashed=false and mimeType!='${FOLDER_MIME}'`, 'modifiedTime desc', 3),
});

export const googleDriveTriggers = [newFile, newFileInFolder, newFolder, updatedFile] as const;
