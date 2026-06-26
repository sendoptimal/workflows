/**
 * Google Docs actions. Each unit talks to the Docs API (documents.get /
 * documents.create / documents.batchUpdate) and/or the Drive API (files.list /
 * copy / update / upload). Every HTTP error is routed through `assertOk`
 * (via the docsGet/docsPost/docsPatch helpers) so the user sees Google's own
 * error text plus a reconnect hint instead of an opaque output-validation error.
 */
import { z } from 'zod';
import { assertOk, defineUnit } from '@ncb/sdk';
import {
  DOC_MIME,
  DOCS,
  DRIVE,
  UPLOAD,
  docsGet,
  docsHint,
  docsPatch,
  docsPost,
  endIndex,
  flattenBody,
  flattenTabs,
  hexToRgbColor,
  jsonHeader,
  loadDocuments,
  loadFolders,
  withSharedDrives,
  type GoogleDoc,
} from './client.js';

const ICON = 'https://ssl.gstatic.com/docs/documents/images/kix-favicon7.ico';

/** A document's web link from its id. */
function docUrl(documentId: string): string {
  return `https://docs.google.com/document/d/${documentId}/edit`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// WRITE
// ═══════════════════════════════════════════════════════════════════════════════

export const docsCreateFromText = defineUnit({
  key: 'docs_create_from_text',
  displayName: 'Create Document From Text',
  description: 'Create a new Google Doc with a title and optional body text.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    title: z.string().meta({ title: 'Title', description: 'Name for the new document.' }),
    text: z
      .string()
      .optional()
      .meta({ title: 'Body Text', description: 'Initial text to insert into the document body.' }),
    folderId: z.string().optional().meta({
      title: 'Folder',
      description: 'Optional Drive folder to move the new document into.',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { folderId: loadFolders },
  run: async (ctx) => {
    const { title, text, folderId } = ctx.inputs;
    const doc = await docsPost<GoogleDoc>(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents`,
      { title },
      'create document',
    );
    const documentId = doc.documentId ?? '';
    if (text) {
      await docsPost(
        ctx.fetch,
        ctx.connection,
        `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
        { requests: [{ insertText: { text, location: { index: 1 } } }] },
        'insert text',
      );
    }
    if (folderId) {
      const params = withSharedDrives(new URLSearchParams({ addParents: folderId, fields: 'id' }));
      await docsPatch(
        ctx.fetch,
        ctx.connection,
        `${DRIVE}/files/${encodeURIComponent(documentId)}?${params.toString()}`,
        {},
        'move document',
      );
    }
    return { documentId, title: doc.title ?? title, url: docUrl(documentId) };
  },
});

export const docsCreateFromTemplate = defineUnit({
  key: 'docs_create_from_template',
  displayName: 'Create Document From Template',
  description: 'Copy a template document and replace {{placeholder}} tokens with your values.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    templateDocId: z
      .string()
      .meta({ title: 'Template Document', description: 'The document to copy as a template.' }),
    title: z.string().meta({ title: 'New Document Title', description: 'Name for the copy.' }),
    replacements: z.record(z.string(), z.string()).meta({
      title: 'Replacements',
      description:
        'Map of placeholder → value. A key "name" replaces every {{name}} in the document.',
    }),
    folderId: z.string().optional().meta({
      title: 'Folder',
      description: 'Optional Drive folder to place the new document into.',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { templateDocId: loadDocuments, folderId: loadFolders },
  run: async (ctx) => {
    const { templateDocId, title, replacements, folderId } = ctx.inputs;
    const copyBody: Record<string, unknown> = { name: title };
    if (folderId) copyBody.parents = [folderId];
    const params = withSharedDrives(new URLSearchParams({ fields: 'id,name' }));
    const copy = await docsPost<{ id?: string; name?: string }>(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(templateDocId)}/copy?${params.toString()}`,
      copyBody,
      'copy template',
    );
    const documentId = copy.id ?? '';
    const requests = Object.entries(replacements).map(([key, value]) => ({
      replaceAllText: {
        containsText: { text: `{{${key}}}`, matchCase: true },
        replaceText: value,
      },
    }));
    let result: unknown = null;
    if (requests.length > 0) {
      result = await docsPost(
        ctx.fetch,
        ctx.connection,
        `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
        { requests },
        'replace placeholders',
      );
    }
    return { documentId, title: copy.name ?? title, url: docUrl(documentId), result };
  },
});

export const docsAppendText = defineUnit({
  key: 'docs_append_text',
  displayName: 'Append Text to Document',
  description: 'Add text to the end of a Google Doc.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
    text: z.string().meta({ title: 'Text', description: 'Text to append at the end of the body.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId, text } = ctx.inputs;
    const doc = await docsGet<GoogleDoc>(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}`,
      'get document',
    );
    const index = endIndex(doc.body);
    return docsPost(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      { requests: [{ insertText: { text, location: { index } } }] },
      'append text',
    );
  },
});

export const docsInsertText = defineUnit({
  key: 'docs_insert_text',
  displayName: 'Insert Text',
  description: 'Insert text at a specific character index in a document.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
    index: z.number().int().min(1).meta({
      title: 'Index',
      description: 'Character index to insert at (1 = start of body).',
    }),
    text: z.string().meta({ title: 'Text', description: 'Text to insert.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId, index, text } = ctx.inputs;
    return docsPost(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      { requests: [{ insertText: { text, location: { index } } }] },
      'insert text',
    );
  },
});

export const docsFindAndReplace = defineUnit({
  key: 'docs_find_and_replace',
  displayName: 'Find and Replace Text',
  description: 'Replace all occurrences of a string in a document.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
    find: z.string().meta({ title: 'Find', description: 'Text to search for.' }),
    replace: z.string().meta({ title: 'Replace With', description: 'Replacement text.' }),
    matchCase: z
      .boolean()
      .default(false)
      .meta({ title: 'Match Case', description: 'Whether the search is case-sensitive.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId, find, replace, matchCase } = ctx.inputs;
    return docsPost(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      {
        requests: [
          { replaceAllText: { containsText: { text: find, matchCase }, replaceText: replace } },
        ],
      },
      'find and replace',
    );
  },
});

export const docsFormatText = defineUnit({
  key: 'docs_format_text',
  displayName: 'Format Text',
  description: 'Apply bold, italic, underline, font size, or text color over a range.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
    startIndex: z
      .number()
      .int()
      .min(1)
      .meta({ title: 'Start Index', description: 'Range start (inclusive).' }),
    endIndex: z
      .number()
      .int()
      .min(2)
      .meta({ title: 'End Index', description: 'Range end (exclusive).' }),
    bold: z.boolean().optional().meta({ title: 'Bold' }),
    italic: z.boolean().optional().meta({ title: 'Italic' }),
    underline: z.boolean().optional().meta({ title: 'Underline' }),
    fontSize: z
      .number()
      .min(1)
      .optional()
      .meta({ title: 'Font Size (pt)', description: 'Point size, e.g. 12.' }),
    foregroundColorHex: z
      .string()
      .optional()
      .meta({ title: 'Text Color', description: 'Hex color e.g. #FF0000.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const {
      documentId,
      startIndex,
      endIndex,
      bold,
      italic,
      underline,
      fontSize,
      foregroundColorHex,
    } = ctx.inputs;
    const textStyle: Record<string, unknown> = {};
    const fields: string[] = [];
    if (bold !== undefined) {
      textStyle.bold = bold;
      fields.push('bold');
    }
    if (italic !== undefined) {
      textStyle.italic = italic;
      fields.push('italic');
    }
    if (underline !== undefined) {
      textStyle.underline = underline;
      fields.push('underline');
    }
    if (fontSize !== undefined) {
      textStyle.fontSize = { magnitude: fontSize, unit: 'PT' };
      fields.push('fontSize');
    }
    if (foregroundColorHex) {
      textStyle.foregroundColor = hexToRgbColor(foregroundColorHex);
      fields.push('foregroundColor');
    }
    if (fields.length === 0) {
      throw new Error('Select at least one formatting option (bold, italic, underline, etc.).');
    }
    return docsPost(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      {
        requests: [
          {
            updateTextStyle: {
              range: { startIndex, endIndex },
              textStyle,
              fields: fields.join(','),
            },
          },
        ],
      },
      'format text',
    );
  },
});

export const docsInsertImage = defineUnit({
  key: 'docs_insert_image',
  displayName: 'Insert Image',
  description: 'Insert an inline image from a public URL at a given index.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
    imageUrl: z
      .string()
      .url()
      .meta({ title: 'Image URL', description: 'Publicly accessible image URL.' }),
    index: z
      .number()
      .int()
      .min(1)
      .meta({ title: 'Index', description: 'Character index to insert the image at.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId, imageUrl, index } = ctx.inputs;
    return docsPost(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      { requests: [{ insertInlineImage: { uri: imageUrl, location: { index } } }] },
      'insert image',
    );
  },
});

export const docsReplaceImage = defineUnit({
  key: 'docs_replace_image',
  displayName: 'Replace Image',
  description: 'Replace an existing inline image (by object id) with one from a URL.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
    imageObjectId: z.string().meta({
      title: 'Image Object ID',
      description: 'The objectId of the existing inline image (from Get Document Content).',
    }),
    imageUrl: z
      .string()
      .url()
      .meta({ title: 'New Image URL', description: 'Publicly accessible replacement image URL.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId, imageObjectId, imageUrl } = ctx.inputs;
    return docsPost(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
      {
        requests: [
          {
            replaceImage: {
              imageObjectId,
              uri: imageUrl,
              imageReplaceMethod: 'CENTER_CROP',
            },
          },
        ],
      },
      'replace image',
    );
  },
});

export const docsUpdateProperties = defineUnit({
  key: 'docs_update_properties',
  displayName: 'Update Document Properties',
  description: 'Rename a document (updates its Drive title).',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
    title: z.string().meta({ title: 'New Title', description: 'New name for the document.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId, title } = ctx.inputs;
    const params = withSharedDrives(new URLSearchParams({ fields: 'id,name,modifiedTime' }));
    return docsPatch(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(documentId)}?${params.toString()}`,
      { name: title },
      'update document properties',
    );
  },
});

/** Fixed boundary; safe because the payload is user document text. */
const MULTIPART_BOUNDARY = '----workflowsGoogleDocsBoundary7MA4YWxkTrZu0gW';

export const docsUploadDocument = defineUnit({
  key: 'docs_upload_document',
  displayName: 'Upload Document',
  description: 'Upload text/markdown/HTML content to Drive and convert it to a Google Doc.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    filename: z
      .string()
      .meta({ title: 'Document Name', description: 'Name for the new document.' }),
    content: z.string().meta({ title: 'Content', description: 'The text/markdown/HTML body.' }),
    contentType: z
      .enum(['text/plain', 'text/markdown', 'text/html'])
      .default('text/plain')
      .meta({ title: 'Content Type', description: 'Source format of the content.' }),
    folderId: z.string().optional().meta({
      title: 'Folder',
      description: 'Optional Drive folder to place the document into.',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { folderId: loadFolders },
  run: async (ctx) => {
    const { filename, content, contentType, folderId } = ctx.inputs as {
      filename: string;
      content: string;
      contentType: string;
      folderId?: string;
    };
    // Multipart upload: part 1 = JSON metadata, part 2 = file bytes. The
    // metadata mimeType (DOC_MIME) tells Drive to convert the upload into a
    // native Google Doc. `ctx.fetch` accepts a string body, so we hand-build
    // the multipart/form-data envelope (like the Mailgun bulk-validation unit).
    const metadata: Record<string, unknown> = { name: filename, mimeType: DOC_MIME };
    if (folderId) metadata.parents = [folderId];
    const body =
      `--${MULTIPART_BOUNDARY}\r\n` +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      `${JSON.stringify(metadata)}\r\n` +
      `--${MULTIPART_BOUNDARY}\r\n` +
      `Content-Type: ${contentType}\r\n\r\n` +
      `${content}\r\n` +
      `--${MULTIPART_BOUNDARY}--\r\n`;
    const params = withSharedDrives(
      new URLSearchParams({ uploadType: 'multipart', fields: 'id,name,mimeType,webViewLink' }),
    );
    const res = await ctx.fetch(`${UPLOAD}/files?${params.toString()}`, {
      method: 'POST',
      headers: {
        ...jsonHeader(ctx.connection),
        'Content-Type': `multipart/related; boundary=${MULTIPART_BOUNDARY}`,
      },
      body,
    });
    await assertOk(res, { provider: 'Google Docs', action: 'upload document', hint: docsHint });
    return res.json();
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// SEARCH / READ
// ═══════════════════════════════════════════════════════════════════════════════

export const docsFindDocument = defineUnit({
  key: 'docs_find_document',
  displayName: 'Find a Document',
  description: 'Search your Google Docs by name or full-text content.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    query: z.string().meta({
      title: 'Search Query',
      description: 'Text to match in the document name or content.',
    }),
    searchFullText: z.boolean().default(false).meta({
      title: 'Search Full Text',
      description: 'Also search inside document content (not just the name).',
    }),
    maxResults: z.number().int().min(1).max(100).default(20).meta({ title: 'Max Results' }),
  }),
  outputs: z.unknown(),
  run: async (ctx) => {
    const { query, searchFullText, maxResults } = ctx.inputs;
    const escaped = query.replace(/'/g, "\\'");
    const match = searchFullText
      ? `(name contains '${escaped}' or fullText contains '${escaped}')`
      : `name contains '${escaped}'`;
    const params = withSharedDrives(
      new URLSearchParams({
        q: `mimeType='${DOC_MIME}' and trashed=false and ${match}`,
        fields: 'files(id,name,createdTime,modifiedTime,webViewLink,parents)',
        pageSize: String(maxResults),
        orderBy: 'modifiedTime desc',
      }),
    );
    const body = await docsGet<{
      files?: { id: string; name: string; webViewLink?: string }[];
    }>(ctx.fetch, ctx.connection, `${DRIVE}/files?${params.toString()}`, 'find document');
    const files = body.files ?? [];
    return { found: files.length > 0, count: files.length, documents: files };
  },
});

export const docsGetContent = defineUnit({
  key: 'docs_get_content',
  displayName: 'Get Document Content',
  description: 'Get a document’s plain text plus its raw structure.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId } = ctx.inputs;
    const doc = await docsGet<GoogleDoc>(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}`,
      'get document content',
    );
    return {
      documentId: doc.documentId ?? documentId,
      title: doc.title ?? '',
      text: flattenBody(doc.body),
      url: docUrl(doc.documentId ?? documentId),
      raw: doc,
    };
  },
});

export const docsFindText = defineUnit({
  key: 'docs_find_text',
  displayName: 'Find Text in Document',
  description: 'Search a document’s text for a query and report occurrences with context.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
    query: z.string().meta({ title: 'Query', description: 'Text to search for.' }),
    matchCase: z
      .boolean()
      .default(false)
      .meta({ title: 'Match Case', description: 'Whether the search is case-sensitive.' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId, query, matchCase } = ctx.inputs;
    const doc = await docsGet<GoogleDoc>(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}`,
      'find text in document',
    );
    const text = flattenBody(doc.body);
    const haystack = matchCase ? text : text.toLowerCase();
    const needle = matchCase ? query : query.toLowerCase();
    const occurrences: { index: number; context: string }[] = [];
    if (needle) {
      let from = 0;
      let at = haystack.indexOf(needle, from);
      while (at !== -1) {
        const start = Math.max(0, at - 40);
        const end = Math.min(text.length, at + needle.length + 40);
        occurrences.push({ index: at, context: text.slice(start, end) });
        from = at + needle.length;
        at = haystack.indexOf(needle, from);
      }
    }
    return { found: occurrences.length > 0, count: occurrences.length, occurrences };
  },
});

export const docsGetTabsContent = defineUnit({
  key: 'docs_get_tabs_content',
  displayName: 'Get Document Tabs Content',
  description: 'Get the text of each tab in a document (Docs API includeTabsContent).',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    documentId: z.string().meta({ title: 'Document' }),
  }),
  outputs: z.unknown(),
  loadOptions: { documentId: loadDocuments },
  run: async (ctx) => {
    const { documentId } = ctx.inputs;
    const doc = await docsGet<GoogleDoc>(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents/${encodeURIComponent(documentId)}?includeTabsContent=true`,
      'get document tabs content',
    );
    const tabs = flattenTabs(doc.tabs);
    // Older single-tab documents return no `tabs[]`; fall back to the body so
    // callers always get at least one tab's content.
    if (tabs.length === 0) {
      return {
        documentId: doc.documentId ?? documentId,
        title: doc.title ?? '',
        tabCount: 1,
        tabs: [{ tabId: '', title: doc.title ?? '', text: flattenBody(doc.body) }],
      };
    }
    return {
      documentId: doc.documentId ?? documentId,
      title: doc.title ?? '',
      tabCount: tabs.length,
      tabs,
    };
  },
});

export const docsFindOrCreate = defineUnit({
  key: 'docs_find_or_create',
  displayName: 'Find or Create Document',
  description: 'Find a document by name; if none exists, create one from text.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string().meta({ title: 'Document Name', description: 'Name to search for / create.' }),
    text: z.string().optional().meta({
      title: 'Body Text',
      description: 'Text to insert if a new document is created.',
    }),
    folderId: z.string().optional().meta({
      title: 'Folder',
      description: 'Optional Drive folder to create the document in (when not found).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { folderId: loadFolders },
  run: async (ctx) => {
    const { name, text, folderId } = ctx.inputs;
    const escaped = name.replace(/'/g, "\\'");
    const params = withSharedDrives(
      new URLSearchParams({
        q: `mimeType='${DOC_MIME}' and trashed=false and name='${escaped}'`,
        fields: 'files(id,name,webViewLink)',
        pageSize: '1',
        orderBy: 'modifiedTime desc',
      }),
    );
    const found = await docsGet<{ files?: { id: string; name: string }[] }>(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files?${params.toString()}`,
      'find document',
    );
    const existing = found.files?.[0];
    if (existing) {
      return {
        created: false,
        documentId: existing.id,
        title: existing.name,
        url: docUrl(existing.id),
      };
    }
    const doc = await docsPost<GoogleDoc>(
      ctx.fetch,
      ctx.connection,
      `${DOCS}/documents`,
      { title: name },
      'create document',
    );
    const documentId = doc.documentId ?? '';
    if (text) {
      await docsPost(
        ctx.fetch,
        ctx.connection,
        `${DOCS}/documents/${encodeURIComponent(documentId)}:batchUpdate`,
        { requests: [{ insertText: { text, location: { index: 1 } } }] },
        'insert text',
      );
    }
    if (folderId) {
      const moveParams = withSharedDrives(
        new URLSearchParams({ addParents: folderId, fields: 'id' }),
      );
      await docsPatch(
        ctx.fetch,
        ctx.connection,
        `${DRIVE}/files/${encodeURIComponent(documentId)}?${moveParams.toString()}`,
        {},
        'move document',
      );
    }
    return { created: true, documentId, title: doc.title ?? name, url: docUrl(documentId) };
  },
});

export const googleDocsUnits = [
  // Write
  docsCreateFromText,
  docsCreateFromTemplate,
  docsAppendText,
  docsInsertText,
  docsFindAndReplace,
  docsFormatText,
  docsInsertImage,
  docsReplaceImage,
  docsUpdateProperties,
  docsUploadDocument,
  // Search / read
  docsFindDocument,
  docsGetContent,
  docsFindText,
  docsGetTabsContent,
  docsFindOrCreate,
] as const;
