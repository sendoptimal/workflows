/**
 * Google Docs polling triggers.
 *
 * Why polling (not webhooks): the Drive `changes`/`files.watch` push channels
 * share one app-level callback URL and expire, a poor fit for the per-trigger
 * /hooks/<publicId> model. Polling reuses the existing poller with no setup.
 *
 * Approach (mirrors the Jira/Forms poll pattern): list recent Google Docs via
 * the Drive API ordered by createdTime/modifiedTime DESC, watermark on the
 * latest timestamp seen. The first poll establishes the watermark and emits
 * nothing (no historical replay); later polls emit only docs past the cursor.
 */
import { z } from 'zod';
import { defineTrigger } from '@ncb/sdk';
import type { PollContext, PollResult, TriggerSampleContext } from '@ncb/sdk';
import { DOC_MIME, DRIVE, docsGet, loadFolders, withSharedDrives } from './client.js';

const ICON = 'https://ssl.gstatic.com/docs/documents/images/kix-favicon7.ico';

const docSampleSchema = z.object({
  id: z.string(),
  name: z.string(),
  createdTime: z.string(),
  modifiedTime: z.string(),
  webViewLink: z.string().optional(),
  parents: z.array(z.string()).optional(),
});
type DocSample = z.infer<typeof docSampleSchema>;

interface RawDriveFile {
  id?: string;
  name?: string;
  createdTime?: string;
  modifiedTime?: string;
  webViewLink?: string;
  parents?: string[];
}

const FIELDS = 'files(id,name,createdTime,modifiedTime,webViewLink,parents)';

function mapFile(f: RawDriveFile): DocSample {
  return {
    id: f.id ?? '',
    name: f.name ?? '',
    createdTime: f.createdTime ?? '',
    modifiedTime: f.modifiedTime ?? '',
    webViewLink: f.webViewLink,
    parents: f.parents,
  };
}

/** Build the Drive list query for documents, optionally scoped to a folder. */
function buildQuery(folderId?: string): string {
  const clauses = [`mimeType='${DOC_MIME}'`, 'trashed=false'];
  if (folderId) clauses.push(`'${folderId}' in parents`);
  return clauses.join(' and ');
}

/** List recent documents ordered by the given time field. */
async function listDocs(
  ctx: { connection: unknown; fetch: PollContext['fetch'] },
  field: 'createdTime' | 'modifiedTime',
  folderId: string | undefined,
  pageSize: number,
): Promise<DocSample[]> {
  const params = withSharedDrives(
    new URLSearchParams({
      q: buildQuery(folderId),
      orderBy: `${field} desc`,
      fields: FIELDS,
      pageSize: String(pageSize),
    }),
  );
  const body = await docsGet<{ files?: RawDriveFile[] }>(
    ctx.fetch,
    ctx.connection,
    `${DRIVE}/files?${params.toString()}`,
    'list documents',
  );
  return (body.files ?? []).map(mapFile);
}

/** Parse an RFC-3339 timestamp to epoch ms; non-parseable → 0. */
function ms(value: string): number {
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

async function pollDocs(
  ctx: PollContext,
  field: 'createdTime' | 'modifiedTime',
): Promise<PollResult<DocSample>> {
  const folderId =
    typeof ctx.nodeInputs.folderId === 'string' && ctx.nodeInputs.folderId
      ? ctx.nodeInputs.folderId
      : undefined;
  const docs = await listDocs(ctx, field, folderId, 100);
  const stamp = (d: DocSample) => ms(field === 'createdTime' ? d.createdTime : d.modifiedTime);
  const maxStamp = docs.reduce((m, d) => Math.max(m, stamp(d)), 0);

  if (ctx.cursor === null) {
    return { items: [], nextCursor: String(maxStamp) };
  }
  const cursorMs = Number(ctx.cursor) || 0;
  const fresh = docs.filter((d) => stamp(d) > cursorMs).sort((a, b) => stamp(a) - stamp(b));
  return { items: fresh, nextCursor: String(Math.max(cursorMs, maxStamp)) };
}

async function sampleDocs(
  ctx: TriggerSampleContext,
  field: 'createdTime' | 'modifiedTime',
): Promise<unknown[]> {
  const folderId =
    typeof ctx.nodeInputs.folderId === 'string' && ctx.nodeInputs.folderId
      ? ctx.nodeInputs.folderId
      : undefined;
  return listDocs(ctx, field, folderId, 3);
}

export const newDocument = defineTrigger<typeof docSampleSchema>({
  key: 'new_document',
  displayName: 'New Document',
  description: 'Fires when a new Google Doc is created in your Drive.',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: docSampleSchema,
  inputs: z.object({}),
  dedupeKey: (d) => d.id,
  poll: (ctx) => pollDocs(ctx, 'createdTime'),
  fetchSamples: (ctx) => sampleDocs(ctx, 'createdTime'),
});

export const newDocumentInFolder = defineTrigger<typeof docSampleSchema>({
  key: 'new_document_in_folder',
  displayName: 'New Document in Folder',
  description: 'Fires when a new Google Doc is created in a specific Drive folder.',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: docSampleSchema,
  inputs: z.object({
    folderId: z
      .string()
      .meta({ title: 'Folder', description: 'The Drive folder to watch for new documents.' }),
  }),
  loadOptions: { folderId: loadFolders },
  dedupeKey: (d) => d.id,
  poll: (ctx) => pollDocs(ctx, 'createdTime'),
  fetchSamples: (ctx) => sampleDocs(ctx, 'createdTime'),
});

export const updatedDocument = defineTrigger<typeof docSampleSchema>({
  key: 'updated_document',
  displayName: 'Updated Document',
  description: 'Fires when a Google Doc is modified (each distinct edit fires once).',
  iconUrl: ICON,
  type: 'polling',
  setupEventLabel: 'Trigger',
  sampleSchema: docSampleSchema,
  inputs: z.object({}),
  // Include the modified stamp so each distinct edit re-fires.
  dedupeKey: (d) => `${d.id}:${d.modifiedTime}`,
  poll: (ctx) => pollDocs(ctx, 'modifiedTime'),
  fetchSamples: (ctx) => sampleDocs(ctx, 'modifiedTime'),
});

export const googleDocsTriggers = [newDocument, newDocumentInFolder, updatedDocument] as const;
