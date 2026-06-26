/**
 * Google Drive actions. Every unit calls the Drive v3 REST API, reads its OAuth
 * token via `getAccessToken`, and routes failures through `assertOk` (with a
 * reconnect hint) so the user sees Drive's own error text. List/get calls carry
 * `supportsAllDrives`/`includeItemsFromAllDrives` so Shared Drives work.
 *
 * Uploads: the Drive API has no JSON-only "create with content" call for binary
 * data, so Upload File / Create File From Text / Replace File hand-build a
 * multipart/related body (metadata part + media part) and POST/PATCH it to the
 * upload host. `ctx.fetch` accepts a string body, which is what we send.
 */
import { z } from 'zod';
import { assertOk, defineUnit } from '@ncb/sdk';
import {
  ALL_DRIVES,
  DRIVE,
  FILE_FIELDS,
  UPLOAD,
  authHeader,
  driveGet,
  driveHint,
  driveSend,
  escapeQ,
  listUrl,
  loadAnyItems,
  loadFiles,
  loadFolders,
  type DriveFile,
} from './client.js';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const ICON = 'https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_48dp.png';

/** Fixed multipart boundary — safe because our parts carry their own lengths. */
const MULTIPART_BOUNDARY = '----workflowsGoogleDriveBoundary7MA4YWxkTrZu';

/**
 * Build a multipart/related body for a Drive media upload: a JSON metadata part
 * followed by the media part. `content` may be raw text or a base64 string.
 *
 * For base64/binary content we MUST emit the body as raw bytes, not a string:
 * a string `body` is UTF-8-encoded on the wire (corrupting non-ASCII bytes), and
 * Drive's multipart upload parser does NOT honor `Content-Transfer-Encoding:
 * base64` (it expects the media part to be the raw bytes). So we base64-decode
 * the content here and concatenate the framing + decoded bytes into a Uint8Array.
 * Text uploads stay a plain string (UTF-8 is correct for text).
 */
function multipartRelated(
  metadata: Record<string, unknown>,
  content: string,
  mimeType: string,
  isBase64: boolean,
): string | Uint8Array {
  const prefix =
    `--${MULTIPART_BOUNDARY}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${JSON.stringify(metadata)}\r\n` +
    `--${MULTIPART_BOUNDARY}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`;
  const suffix = `\r\n--${MULTIPART_BOUNDARY}--\r\n`;
  if (!isBase64) return `${prefix}${content}${suffix}`;
  const media = Buffer.from(content, 'base64');
  const head = Buffer.from(prefix, 'utf8');
  const tail = Buffer.from(suffix, 'utf8');
  return new Uint8Array(Buffer.concat([head, media, tail]));
}

function multipartHeaders(connection: unknown): Record<string, string> {
  return {
    ...authHeader(connection),
    'Content-Type': `multipart/related; boundary=${MULTIPART_BOUNDARY}`,
  };
}

/** Find files by a composed query; returns the (possibly empty) matches. */
async function searchFiles(
  ctx: { connection: unknown; fetch: Parameters<typeof driveGet>[0] },
  q: string,
  pageSize: number,
): Promise<DriveFile[]> {
  const body = await driveGet<{ files?: DriveFile[] }>(
    ctx.fetch,
    ctx.connection,
    listUrl({
      q,
      fields: `files(${FILE_FIELDS})`,
      pageSize: String(pageSize),
      orderBy: 'modifiedTime desc',
    }),
    'search files',
  );
  return body.files ?? [];
}

// ═══════════════════════════════════════════════════════════════════════════════
// WRITE — uploads & creation
// ═══════════════════════════════════════════════════════════════════════════════

export const driveUploadFile = defineUnit({
  key: 'drive_upload_file',
  displayName: 'Upload File',
  description: 'Upload a new file to Google Drive from text or base64-encoded content.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    filename: z.string().min(1).meta({ title: 'File Name', description: 'Name for the new file.' }),
    content: z.string().meta({
      title: 'File Content',
      description: 'The file body. Plain text, or base64 if "Content is Base64" is enabled.',
    }),
    isBase64: z.boolean().default(false).meta({
      title: 'Content is Base64',
      description: 'Enable when the content is base64-encoded binary (images, PDFs, etc.).',
    }),
    mimeType: z.string().optional().meta({
      title: 'MIME Type',
      description: 'Content type, e.g. text/plain or image/png. Defaults to text/plain.',
    }),
    parentFolderId: z
      .string()
      .optional()
      .meta({ title: 'Parent Folder', description: 'Folder to place the file in (optional).' }),
  }),
  outputs: z.unknown(),
  loadOptions: { parentFolderId: loadFolders },
  run: async (ctx) => {
    const { filename, content, isBase64, mimeType, parentFolderId } = ctx.inputs;
    const metadata: Record<string, unknown> = { name: filename };
    if (parentFolderId) metadata.parents = [parentFolderId];
    const params = new URLSearchParams({
      ...ALL_DRIVES,
      uploadType: 'multipart',
      fields: FILE_FIELDS,
    });
    const res = await ctx.fetch(`${UPLOAD}/files?${params.toString()}`, {
      method: 'POST',
      headers: multipartHeaders(ctx.connection),
      body: multipartRelated(metadata, content, mimeType ?? 'text/plain', isBase64),
    });
    await assertOk(res, { provider: 'Google Drive', action: 'upload file', hint: driveHint });
    return res.json();
  },
});

export const driveCreateFileFromText = defineUnit({
  key: 'drive_create_file_from_text',
  displayName: 'Create File From Text',
  description: 'Create a plain-text file (or convert it to a Google Doc) from a text string.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    filename: z.string().min(1).meta({ title: 'File Name' }),
    text: z
      .string()
      .meta({ title: 'Text Content', description: 'The text to write into the file.' }),
    convertToGoogleDoc: z.boolean().default(false).meta({
      title: 'Convert to Google Doc',
      description: 'Import the text as a Google Doc instead of a plain .txt file.',
    }),
    parentFolderId: z
      .string()
      .optional()
      .meta({ title: 'Parent Folder', description: 'Folder to place the file in (optional).' }),
  }),
  outputs: z.unknown(),
  loadOptions: { parentFolderId: loadFolders },
  run: async (ctx) => {
    const { filename, text, convertToGoogleDoc, parentFolderId } = ctx.inputs;
    const metadata: Record<string, unknown> = { name: filename };
    if (parentFolderId) metadata.parents = [parentFolderId];
    if (convertToGoogleDoc) metadata.mimeType = 'application/vnd.google-apps.document';
    const params = new URLSearchParams({
      ...ALL_DRIVES,
      uploadType: 'multipart',
      fields: FILE_FIELDS,
    });
    const res = await ctx.fetch(`${UPLOAD}/files?${params.toString()}`, {
      method: 'POST',
      headers: multipartHeaders(ctx.connection),
      body: multipartRelated(metadata, text, 'text/plain', false),
    });
    await assertOk(res, {
      provider: 'Google Drive',
      action: 'create file from text',
      hint: driveHint,
    });
    return res.json();
  },
});

export const driveReplaceFile = defineUnit({
  key: 'drive_replace_file',
  displayName: 'Replace File',
  description: 'Overwrite the contents of an existing file with new text or base64 content.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File', description: 'The file whose contents to replace.' }),
    content: z.string().meta({ title: 'New Content', description: 'Replacement file body.' }),
    isBase64: z.boolean().default(false).meta({
      title: 'Content is Base64',
      description: 'Enable when the content is base64-encoded binary.',
    }),
    mimeType: z.string().optional().meta({
      title: 'MIME Type',
      description: 'Content type of the new body. Defaults to text/plain.',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadFiles },
  run: async (ctx) => {
    const { fileId, content, isBase64, mimeType } = ctx.inputs;
    const params = new URLSearchParams({
      ...ALL_DRIVES,
      uploadType: 'multipart',
      fields: FILE_FIELDS,
    });
    const res = await ctx.fetch(
      `${UPLOAD}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      {
        method: 'PATCH',
        headers: multipartHeaders(ctx.connection),
        body: multipartRelated({}, content, mimeType ?? 'text/plain', isBase64),
      },
    );
    await assertOk(res, { provider: 'Google Drive', action: 'replace file', hint: driveHint });
    return res.json();
  },
});

export const driveCreateFolder = defineUnit({
  key: 'drive_create_folder',
  displayName: 'Create Folder',
  description: 'Create a new folder, optionally inside a parent folder.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string().min(1).meta({ title: 'Folder Name' }),
    parentFolderId: z.string().optional().meta({
      title: 'Parent Folder',
      description: 'Folder to create this folder inside (optional).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { parentFolderId: loadFolders },
  run: async (ctx) => {
    const { name, parentFolderId } = ctx.inputs;
    const metadata: Record<string, unknown> = { name, mimeType: FOLDER_MIME };
    if (parentFolderId) metadata.parents = [parentFolderId];
    const params = new URLSearchParams({ ...ALL_DRIVES, fields: FILE_FIELDS });
    return driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files?${params.toString()}`,
      'POST',
      metadata,
      'create folder',
    );
  },
});

export const driveCreateShortcut = defineUnit({
  key: 'drive_create_shortcut',
  displayName: 'Create Shortcut',
  description: 'Create a Drive shortcut pointing to an existing file or folder.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    targetId: z
      .string()
      .meta({ title: 'Target', description: 'The file or folder the shortcut points to.' }),
    name: z.string().min(1).meta({ title: 'Shortcut Name' }),
    parentFolderId: z
      .string()
      .optional()
      .meta({ title: 'Parent Folder', description: 'Folder to place the shortcut in (optional).' }),
  }),
  outputs: z.unknown(),
  loadOptions: { targetId: loadAnyItems, parentFolderId: loadFolders },
  run: async (ctx) => {
    const { targetId, name, parentFolderId } = ctx.inputs;
    const metadata: Record<string, unknown> = {
      name,
      mimeType: SHORTCUT_MIME,
      shortcutDetails: { targetId },
    };
    if (parentFolderId) metadata.parents = [parentFolderId];
    const params = new URLSearchParams({ ...ALL_DRIVES, fields: FILE_FIELDS });
    return driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files?${params.toString()}`,
      'POST',
      metadata,
      'create shortcut',
    );
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// WRITE — modify existing files
// ═══════════════════════════════════════════════════════════════════════════════

export const driveCopyFile = defineUnit({
  key: 'drive_copy_file',
  displayName: 'Copy File',
  description: 'Make a copy of a file, optionally with a new name and/or in a new folder.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File to Copy' }),
    newName: z
      .string()
      .optional()
      .meta({ title: 'New Name', description: 'Name for the copy (optional).' }),
    parentFolderId: z
      .string()
      .optional()
      .meta({ title: 'Destination Folder', description: 'Folder for the copy (optional).' }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadFiles, parentFolderId: loadFolders },
  run: async (ctx) => {
    const { fileId, newName, parentFolderId } = ctx.inputs;
    const metadata: Record<string, unknown> = {};
    if (newName) metadata.name = newName;
    if (parentFolderId) metadata.parents = [parentFolderId];
    const params = new URLSearchParams({ ...ALL_DRIVES, fields: FILE_FIELDS });
    return driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}/copy?${params.toString()}`,
      'POST',
      metadata,
      'copy file',
    );
  },
});

export const driveMoveFile = defineUnit({
  key: 'drive_move_file',
  displayName: 'Move File',
  description: 'Move a file into a different folder.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File to Move' }),
    destinationFolderId: z.string().meta({ title: 'Destination Folder' }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadFiles, destinationFolderId: loadFolders },
  run: async (ctx) => {
    const { fileId, destinationFolderId } = ctx.inputs;
    // Need the current parents to remove them as we add the new one.
    const current = await driveGet<{ parents?: string[] }>(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?fields=parents&${new URLSearchParams(ALL_DRIVES).toString()}`,
      'get file parents',
    );
    const removeParents = (current.parents ?? []).join(',');
    const params = new URLSearchParams({
      ...ALL_DRIVES,
      addParents: destinationFolderId,
      fields: FILE_FIELDS,
    });
    if (removeParents) params.set('removeParents', removeParents);
    return driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      'PATCH',
      {},
      'move file',
    );
  },
});

export const driveRename = defineUnit({
  key: 'drive_rename',
  displayName: 'Update File/Folder Name',
  description: 'Rename a file or folder.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File or Folder' }),
    newName: z.string().min(1).meta({ title: 'New Name' }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadAnyItems },
  run: async (ctx) => {
    const { fileId, newName } = ctx.inputs;
    const params = new URLSearchParams({ ...ALL_DRIVES, fields: FILE_FIELDS });
    return driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      'PATCH',
      { name: newName },
      'rename',
    );
  },
});

export const driveUpdateMetadata = defineUnit({
  key: 'drive_update_metadata',
  displayName: 'Update File or Folder Metadata',
  description: 'Update arbitrary metadata such as description, starred status, or a new name.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File or Folder' }),
    name: z.string().optional().meta({ title: 'Name' }),
    description: z.string().optional().meta({ title: 'Description' }),
    starred: z
      .boolean()
      .optional()
      .meta({ title: 'Starred', description: 'Mark as starred (true) or unstarred (false).' }),
    metadata: z.record(z.string(), z.unknown()).optional().meta({
      title: 'Additional Metadata',
      description: 'Any extra raw Drive file fields to set (advanced).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadAnyItems },
  run: async (ctx) => {
    const { fileId, name, description, starred, metadata } = ctx.inputs;
    const body: Record<string, unknown> = { ...(metadata ?? {}) };
    if (name !== undefined) body.name = name;
    if (description !== undefined) body.description = description;
    if (starred !== undefined) body.starred = starred;
    const params = new URLSearchParams({ ...ALL_DRIVES, fields: FILE_FIELDS });
    return driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      'PATCH',
      body,
      'update metadata',
    );
  },
});

export const driveTrashFile = defineUnit({
  key: 'drive_trash_file',
  displayName: 'Delete File (Trash)',
  description: 'Move a file or folder to the trash. It can be restored later.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File or Folder' }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadAnyItems },
  run: async (ctx) => {
    const { fileId } = ctx.inputs;
    const params = new URLSearchParams({ ...ALL_DRIVES, fields: FILE_FIELDS });
    return driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      'PATCH',
      { trashed: true },
      'trash file',
    );
  },
});

export const driveDeleteFile = defineUnit({
  key: 'drive_delete_file',
  displayName: 'Delete File (Permanent)',
  description: 'Permanently delete a file or folder. This cannot be undone.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File or Folder' }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadAnyItems },
  run: async (ctx) => {
    const { fileId } = ctx.inputs;
    const params = new URLSearchParams(ALL_DRIVES);
    await driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      'DELETE',
      undefined,
      'delete file',
    );
    return { deleted: true, fileId };
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// SHARING / PERMISSIONS
// ═══════════════════════════════════════════════════════════════════════════════

export const driveAddSharingPreference = defineUnit({
  key: 'drive_add_sharing_preference',
  displayName: 'Add File Sharing Preference',
  description: 'Grant a user, group, domain, or anyone access to a file or folder.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File or Folder' }),
    role: z
      .enum(['reader', 'commenter', 'writer', 'fileOrganizer', 'organizer', 'owner'])
      .default('reader')
      .meta({ title: 'Role', description: 'The level of access to grant.' }),
    type: z
      .enum(['user', 'group', 'domain', 'anyone'])
      .default('user')
      .meta({ title: 'Grantee Type' }),
    emailAddress: z.string().optional().meta({
      title: 'Email Address',
      description: 'Required for user/group grants.',
    }),
    domain: z
      .string()
      .optional()
      .meta({ title: 'Domain', description: 'Required for domain grants, e.g. example.com.' }),
    sendNotificationEmail: z.boolean().default(false).meta({
      title: 'Send Notification Email',
      description: 'Email the grantee about the new access (user/group only).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadAnyItems },
  run: async (ctx) => {
    const { fileId, role, type, emailAddress, domain, sendNotificationEmail } = ctx.inputs as {
      fileId: string;
      role: string;
      type: string;
      emailAddress?: string;
      domain?: string;
      sendNotificationEmail: boolean;
    };
    const permission: Record<string, unknown> = { role, type };
    if ((type === 'user' || type === 'group') && emailAddress)
      permission.emailAddress = emailAddress;
    if (type === 'domain' && domain) permission.domain = domain;
    const params = new URLSearchParams({
      ...ALL_DRIVES,
      sendNotificationEmail: String(sendNotificationEmail),
    });
    // Drive rejects an ownership grant unless transferOwnership is set (and it
    // only works for user grants on My Drive items).
    if (role === 'owner') params.set('transferOwnership', 'true');
    return driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions?${params.toString()}`,
      'POST',
      permission,
      'add sharing preference',
    );
  },
});

export const driveRemovePermission = defineUnit({
  key: 'drive_remove_permission',
  displayName: 'Remove File Permission',
  description: 'Revoke a previously granted permission from a file or folder.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File or Folder' }),
    permissionId: z.string().meta({
      title: 'Permission ID',
      description: 'The id of the permission to remove (see Get File Permissions).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadAnyItems },
  run: async (ctx) => {
    const { fileId, permissionId } = ctx.inputs;
    const params = new URLSearchParams(ALL_DRIVES);
    await driveSend(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}?${params.toString()}`,
      'DELETE',
      undefined,
      'remove permission',
    );
    return { removed: true, fileId, permissionId };
  },
});

export const driveGetPermissions = defineUnit({
  key: 'drive_get_permissions',
  displayName: 'Get File Permissions',
  description: 'List all permissions (who has access) on a file or folder.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File or Folder' }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadAnyItems },
  run: async (ctx) => {
    const { fileId } = ctx.inputs;
    const params = new URLSearchParams({
      ...ALL_DRIVES,
      fields: 'permissions(id,type,role,emailAddress,domain,displayName,deleted)',
      pageSize: '100',
    });
    return driveGet(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions?${params.toString()}`,
      'get permissions',
    );
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// SEARCH / READ
// ═══════════════════════════════════════════════════════════════════════════════

export const driveFindFile = defineUnit({
  key: 'drive_find_file',
  displayName: 'Find a File',
  description: 'Search for a file by name or full-text content.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z
      .string()
      .optional()
      .meta({ title: 'File Name', description: 'Exact file name to match (optional).' }),
    fullText: z
      .string()
      .optional()
      .meta({ title: 'Contains Text', description: 'Search file names and contents (optional).' }),
    parentFolderId: z
      .string()
      .optional()
      .meta({ title: 'In Folder', description: 'Restrict the search to a folder (optional).' }),
  }),
  outputs: z.unknown(),
  loadOptions: { parentFolderId: loadFolders },
  run: async (ctx) => {
    const { name, fullText, parentFolderId } = ctx.inputs;
    const clauses = [`mimeType!='${FOLDER_MIME}'`, 'trashed=false'];
    if (name) clauses.push(`name='${escapeQ(name)}'`);
    if (fullText) clauses.push(`fullText contains '${escapeQ(fullText)}'`);
    if (parentFolderId) clauses.push(`'${escapeQ(parentFolderId)}' in parents`);
    const files = await searchFiles(ctx, clauses.join(' and '), 50);
    return { found: files.length > 0, file: files[0] ?? null, files, count: files.length };
  },
});

export const driveFindFolder = defineUnit({
  key: 'drive_find_folder',
  displayName: 'Find a Folder',
  description: 'Search for a folder by name.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string().meta({ title: 'Folder Name', description: 'Exact folder name to match.' }),
    parentFolderId: z.string().optional().meta({
      title: 'In Folder',
      description: 'Restrict the search to a parent folder (optional).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { parentFolderId: loadFolders },
  run: async (ctx) => {
    const { name, parentFolderId } = ctx.inputs;
    const clauses = [`mimeType='${FOLDER_MIME}'`, 'trashed=false', `name='${escapeQ(name)}'`];
    if (parentFolderId) clauses.push(`'${escapeQ(parentFolderId)}' in parents`);
    const folders = await searchFiles(ctx, clauses.join(' and '), 50);
    return {
      found: folders.length > 0,
      folder: folders[0] ?? null,
      folders,
      count: folders.length,
    };
  },
});

export const driveGetById = defineUnit({
  key: 'drive_get_by_id',
  displayName: 'Retrieve File or Folder by ID',
  description: 'Fetch a file or folder resource by its Drive ID.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    fileId: z.string().meta({ title: 'File or Folder ID' }),
  }),
  outputs: z.unknown(),
  loadOptions: { fileId: loadAnyItems },
  run: async (ctx) => {
    const { fileId } = ctx.inputs;
    const params = new URLSearchParams({ ...ALL_DRIVES, fields: FILE_FIELDS });
    return driveGet(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      'retrieve by id',
    );
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// FIND-OR-CREATE
// ═══════════════════════════════════════════════════════════════════════════════

export const driveFindOrCreateFile = defineUnit({
  key: 'drive_find_or_create_file',
  displayName: 'Find or Create File',
  description: 'Find a file by name; if none exists, create a text file with that name.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string().min(1).meta({ title: 'File Name' }),
    text: z
      .string()
      .default('')
      .meta({ title: 'Text Content', description: 'Content used only when the file is created.' }),
    parentFolderId: z.string().optional().meta({
      title: 'Folder',
      description: 'Folder to search in and create the file in (optional).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { parentFolderId: loadFolders },
  run: async (ctx) => {
    const { name, text, parentFolderId } = ctx.inputs;
    const clauses = [`mimeType!='${FOLDER_MIME}'`, 'trashed=false', `name='${escapeQ(name)}'`];
    if (parentFolderId) clauses.push(`'${escapeQ(parentFolderId)}' in parents`);
    const existing = await searchFiles(ctx, clauses.join(' and '), 1);
    if (existing.length > 0) return { created: false, file: existing[0] };
    const metadata: Record<string, unknown> = { name };
    if (parentFolderId) metadata.parents = [parentFolderId];
    const params = new URLSearchParams({
      ...ALL_DRIVES,
      uploadType: 'multipart',
      fields: FILE_FIELDS,
    });
    const res = await ctx.fetch(`${UPLOAD}/files?${params.toString()}`, {
      method: 'POST',
      headers: multipartHeaders(ctx.connection),
      body: multipartRelated(metadata, text, 'text/plain', false),
    });
    await assertOk(res, { provider: 'Google Drive', action: 'create file', hint: driveHint });
    return { created: true, file: await res.json() };
  },
});

export const driveFindOrCreateFolder = defineUnit({
  key: 'drive_find_or_create_folder',
  displayName: 'Find or Create Folder',
  description: 'Find a folder by name; if none exists, create it.',
  iconUrl: ICON,
  category: 'data',
  version: 1,
  auth: { type: 'oauth2', required: true },
  inputs: z.object({
    name: z.string().min(1).meta({ title: 'Folder Name' }),
    parentFolderId: z.string().optional().meta({
      title: 'Parent Folder',
      description: 'Folder to search in and create in (optional).',
    }),
  }),
  outputs: z.unknown(),
  loadOptions: { parentFolderId: loadFolders },
  run: async (ctx) => {
    const { name, parentFolderId } = ctx.inputs;
    const clauses = [`mimeType='${FOLDER_MIME}'`, 'trashed=false', `name='${escapeQ(name)}'`];
    if (parentFolderId) clauses.push(`'${escapeQ(parentFolderId)}' in parents`);
    const existing = await searchFiles(ctx, clauses.join(' and '), 1);
    if (existing.length > 0) return { created: false, folder: existing[0] };
    const metadata: Record<string, unknown> = { name, mimeType: FOLDER_MIME };
    if (parentFolderId) metadata.parents = [parentFolderId];
    const params = new URLSearchParams({ ...ALL_DRIVES, fields: FILE_FIELDS });
    const created = await driveSend<DriveFile>(
      ctx.fetch,
      ctx.connection,
      `${DRIVE}/files?${params.toString()}`,
      'POST',
      metadata,
      'create folder',
    );
    return { created: true, folder: created };
  },
});

export const googleDriveUnits = [
  // Write — uploads & creation
  driveUploadFile,
  driveCreateFileFromText,
  driveReplaceFile,
  driveCreateFolder,
  driveCreateShortcut,
  // Write — modify
  driveCopyFile,
  driveMoveFile,
  driveRename,
  driveUpdateMetadata,
  driveTrashFile,
  driveDeleteFile,
  // Sharing
  driveAddSharingPreference,
  driveRemovePermission,
  driveGetPermissions,
  // Search / read
  driveFindFile,
  driveFindFolder,
  driveGetById,
  // Find-or-create
  driveFindOrCreateFile,
  driveFindOrCreateFolder,
] as const;
