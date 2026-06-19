/**
 * Shared Google Docs helpers used by units and triggers.
 *
 * Google Docs are Drive files, so this pack talks to three Google APIs:
 *   - DOCS   (https://docs.googleapis.com/v1)            — documents.get / create / batchUpdate
 *   - DRIVE  (https://www.googleapis.com/drive/v3)       — files.list / copy / update / get
 *   - UPLOAD (https://www.googleapis.com/upload/drive/v3) — multipart file upload + convert
 *
 * All HTTP errors are routed through `assertOk` so the user sees Google's own
 * error text (with a reconnect hint) rather than an opaque output-validation
 * failure. Drive list/get calls pass supportsAllDrives + includeItemsFromAllDrives
 * so documents in shared drives are visible too.
 */
import { assertOk, getAccessToken } from '@ncb/sdk';
import type { LoadOptionsContext, OptionItem, SafeFetch } from '@ncb/sdk';

export const DOCS = 'https://docs.googleapis.com/v1';
export const DRIVE = 'https://www.googleapis.com/drive/v3';
export const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

export const DOC_MIME = 'application/vnd.google-apps.document';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** Append a reconnect hint when a request fails with a token/scope problem. */
export function docsHint(status: number): string | undefined {
  if (status === 401 || status === 403) {
    return 'disconnect and reconnect your Google Docs account to grant the required Docs + Drive permissions';
  }
  return undefined;
}

export function authHeader(connection: unknown): Record<string, string> {
  return { Authorization: `Bearer ${getAccessToken(connection)}` };
}
export function jsonHeader(connection: unknown): Record<string, string> {
  return { ...authHeader(connection), 'Content-Type': 'application/json' };
}

/** Append the shared-drive flags every Drive list/get call needs. */
export function withSharedDrives(params: URLSearchParams): URLSearchParams {
  params.set('supportsAllDrives', 'true');
  params.set('includeItemsFromAllDrives', 'true');
  return params;
}

export async function docsGet<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  action: string,
): Promise<T> {
  const res = await fetch(url, { headers: authHeader(connection) });
  await assertOk(res, { provider: 'Google Docs', action, hint: docsHint });
  return res.json<T>();
}

export async function docsPost<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  body: unknown,
  action: string,
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: jsonHeader(connection),
    body: JSON.stringify(body),
  });
  await assertOk(res, { provider: 'Google Docs', action, hint: docsHint });
  return res.json<T>();
}

export async function docsPatch<T>(
  fetch: SafeFetch,
  connection: unknown,
  url: string,
  body: unknown,
  action: string,
): Promise<T> {
  const res = await fetch(url, {
    method: 'PATCH',
    headers: jsonHeader(connection),
    body: JSON.stringify(body),
  });
  await assertOk(res, { provider: 'Google Docs', action, hint: docsHint });
  return res.json<T>();
}

// ─── Docs API types (partial) ───────────────────────────────────────────────

interface ParagraphElement {
  textRun?: { content?: string };
}
interface StructuralElement {
  endIndex?: number;
  paragraph?: { elements?: ParagraphElement[] };
  table?: { tableRows?: { tableCells?: { content?: StructuralElement[] }[] }[] };
}
interface DocBody {
  content?: StructuralElement[];
}
interface DocTab {
  tabProperties?: { tabId?: string; title?: string };
  documentTab?: { body?: DocBody };
  childTabs?: DocTab[];
}
export interface GoogleDoc {
  documentId?: string;
  title?: string;
  revisionId?: string;
  body?: DocBody;
  tabs?: DocTab[];
}

/** Flatten a Docs body's paragraph/table text runs into a plain string. */
export function flattenBody(body: DocBody | undefined): string {
  if (!body?.content) return '';
  let out = '';
  const walk = (elements: StructuralElement[]) => {
    for (const el of elements) {
      if (el.paragraph?.elements) {
        for (const pe of el.paragraph.elements) {
          out += pe.textRun?.content ?? '';
        }
      }
      if (el.table?.tableRows) {
        for (const row of el.table.tableRows) {
          for (const cell of row.tableCells ?? []) {
            if (cell.content) walk(cell.content);
          }
        }
      }
    }
  };
  walk(body.content);
  return out;
}

/**
 * End-of-body insertion index. Docs documents always have a trailing newline
 * the API won't let us insert after, so we target endIndex - 1 of the body.
 */
export function endIndex(body: DocBody | undefined): number {
  const content = body?.content ?? [];
  const last = content[content.length - 1];
  const end = last?.endIndex ?? 1;
  return Math.max(1, end - 1);
}

/** Recursively flatten a document's tabs into [{ tabId, title, text }]. */
export function flattenTabs(
  tabs: DocTab[] | undefined,
): { tabId: string; title: string; text: string }[] {
  const out: { tabId: string; title: string; text: string }[] = [];
  const walk = (list: DocTab[]) => {
    for (const tab of list) {
      out.push({
        tabId: tab.tabProperties?.tabId ?? '',
        title: tab.tabProperties?.title ?? '',
        text: flattenBody(tab.documentTab?.body),
      });
      if (tab.childTabs) walk(tab.childTabs);
    }
  };
  walk(tabs ?? []);
  return out;
}

/** Convert a #RRGGBB hex string to a Docs API OptionalColor (0..1 floats). */
export function hexToRgbColor(hex: string): {
  color: { rgbColor: { red: number; green: number; blue: number } };
} {
  const h = hex.replace('#', '');
  return {
    color: {
      rgbColor: {
        red: parseInt(h.slice(0, 2), 16) / 255,
        green: parseInt(h.slice(2, 4), 16) / 255,
        blue: parseInt(h.slice(4, 6), 16) / 255,
      },
    },
  };
}

// ─── loadOptions ────────────────────────────────────────────────────────────

/** Lists the user's Google Docs via Drive → document dropdowns. */
export async function loadDocuments(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const params = withSharedDrives(
    new URLSearchParams({
      q: `mimeType='${DOC_MIME}' and trashed=false`,
      fields: 'files(id,name)',
      pageSize: '100',
      orderBy: 'modifiedTime desc',
    }),
  );
  const body = await docsGet<{ files?: { id: string; name: string }[] }>(
    ctx.fetch,
    ctx.connection,
    `${DRIVE}/files?${params.toString()}`,
    'list documents',
  );
  return (body.files ?? []).map((f) => ({ label: f.name, value: f.id }));
}

/** Lists the user's Drive folders → folder dropdowns. */
export async function loadFolders(ctx: LoadOptionsContext): Promise<OptionItem[]> {
  const params = withSharedDrives(
    new URLSearchParams({
      q: `mimeType='${FOLDER_MIME}' and trashed=false`,
      fields: 'files(id,name)',
      pageSize: '100',
      orderBy: 'name',
    }),
  );
  const body = await docsGet<{ files?: { id: string; name: string }[] }>(
    ctx.fetch,
    ctx.connection,
    `${DRIVE}/files?${params.toString()}`,
    'list folders',
  );
  return (body.files ?? []).map((f) => ({ label: f.name, value: f.id }));
}
