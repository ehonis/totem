// The owner's Google Drive, with cell-level Sheets and Docs edits, listed when Totem has a
// Google OAuth client. No sharing and no permanent delete. Ids are "account:id"; a bare id
// works with one account connected (docs/drive.md).
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

const S_FILE_ID = { type: 'string', description: 'File id as returned (account:id). A bare Drive id, or one from a docs.google.com URL, works with one account connected.' }
const S_DRIVE_ACCOUNT = { type: 'string', description: 'Account label or address. Omit with one account connected; for search, omit to search all.' }
const S_CELLS = { type: 'array', items: { type: 'array', items: {} }, description: 'Rows of cells: [["Task", "High"], ["Other", "Low"]]. Strings, numbers, booleans; "=..." is a formula.' }
const S_DRIVE_FILE = 'id, account, name, type (doc|sheet|slides|folder|form|pdf|file), mimeType, modifiedTime, size, owners, parents, url, starred, trashed.'
const S_FILE_OUT = { ...S_OBJ, description: `The file: ${S_DRIVE_FILE}` }

export const drive: ToolFamily = {
  id: 'drive',
  gateway: 'bridge',
  about: 'The owner\'s Google Drive, Sheets and Docs, via the Totem bridge',
  gatewayInstructions: 'drive__* (when present) are his Google Drive accounts: search, read, create, copy, move and trash '
    + 'files, and edit Google Sheets (read_sheet, write_sheet, append_sheet, batch_update_sheet) and Docs '
    + '(edit_doc) in place. They cannot share a file.',
  tools: [
    {
      name: 'totem_drive_list_accounts',
      title: 'Google Drive accounts',
      description: 'The owner\'s connected Google Drive accounts: label, address, storage, and whether the sign-in still works. Call this first if any other totem_drive_* tool fails.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: out({ configured: S_BOOL, accounts: S_LIST('label, email, name, storage, status (ok|error), error, connectedAt.') }, { required: ['fetchedAt', 'accounts'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_drive_search',
      title: 'Search Drive',
      description:
        'Find files in the owner\'s Drive (his own and shared with him, shared drives included), newest first. '
        + 'query is plain words matched against names and contents; q is Drive\'s own query syntax '
        + '(name = \'Budget\', modifiedTime > \'2026-01-01\', \'me\' in owners). type narrows to doc, sheet, slides, folder, pdf or a MIME type. '
        + 'Trashed files are left out unless includeTrashed. Open a hit with totem_drive_read_file.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Plain words to find in file names or contents.' },
          q: { type: 'string', description: 'A Drive API query, combined with the rest by "and".' },
          type: { type: 'string', description: 'doc, sheet, slides, folder, form, pdf, or a MIME type.' },
          folderId: { type: 'string', description: 'Only files directly inside this folder (account:id).' },
          account: S_DRIVE_ACCOUNT,
          max: { type: 'integer', minimum: 1, maximum: 100, description: 'Per account. Default 25.' },
          pageToken: { type: 'string', description: 'From nextPageTokens, for the next page of one account.' },
          includeTrashed: { type: 'boolean', description: 'Include files in Trash. Default false.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        q: { ...S_STR, description: 'The Drive query that ran.' }, files: S_LIST(S_DRIVE_FILE),
        nextPageTokens: { ...S_OBJ, description: 'Per account, pass one back as pageToken for more.' },
        errors: { type: 'array', items: S_STR, description: 'Accounts that could not be searched.' },
      }, { required: ['fetchedAt', 'files'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_drive_read_file',
      title: 'Read a Drive file',
      description:
        'Open a file. A Google Doc comes back as Markdown, Slides as text, a Sheet as its tabs plus the first tab\'s cells '
        + '(read more with totem_drive_read_sheet), a folder as its contents, a text file as text. Anything else '
        + '(PDF, .xlsx, .docx, images) is saved to a file on this machine and its path returned, to open with your own tools.',
      inputSchema: {
        type: 'object',
        properties: {
          id: S_FILE_ID,
          account: S_DRIVE_ACCOUNT,
          maxChars: { type: 'integer', minimum: 500, maximum: 300000, description: 'Longest text returned. Default 30000.' },
          maxRows: { type: 'integer', minimum: 1, maximum: 2000, description: 'Rows of a Sheet\'s first tab to preview. Default 200.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({
        file: S_FILE_OUT,
        format: { ...S_STR, description: 'markdown, text, sheet, folder, download or unsupported.' },
        content: S_STR,
        tabs: S_LIST('For a Sheet: sheetId, title, rows, columns, frozenRows.'),
        preview: { ...S_OBJ, description: 'For a Sheet: the first tab\'s range and values.' },
        files: S_LIST(`For a folder: ${S_DRIVE_FILE}`),
        path: { ...S_STR, description: 'For a download: the file on this machine.' },
        nextStep: S_STR,
      }, { required: ['fetchedAt', 'file', 'format'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_drive_create_file',
      title: 'Create a Drive file',
      description:
        'Create a Google Doc (from plain text or Markdown), a Google Sheet (from CSV), empty Slides, a folder, or a plain file. '
        + 'Goes in My Drive unless folderId says where.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'File name. Required.' },
          type: { type: 'string', enum: ['doc', 'sheet', 'slides', 'folder', 'file'], description: 'Default doc.' },
          content: { type: 'string', description: 'Doc: text or Markdown. Sheet: CSV. File: its contents. Optional.' },
          format: { type: 'string', enum: ['text', 'markdown'], description: 'For a Doc, how to read content. Default text.' },
          mimeType: { type: 'string', description: 'For type file: its MIME type. Default text/plain.' },
          folderId: { type: 'string', description: 'Folder to create it in (account:id).' },
          account: S_DRIVE_ACCOUNT,
        },
        required: ['name'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, file: S_FILE_OUT }, { required: ['fetchedAt', 'ok', 'file'] }),
      annotations: ANN.addRemote,
      audit: 'drive.file.create',
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_drive_copy_file',
      title: 'Copy a Drive file',
      description:
        'Copy a file, optionally renamed or into another folder. With convert:true an uploaded Office or CSV file '
        + '(.xlsx, .docx, .pptx, .csv) becomes a native Google Sheet, Doc or Slides that the Sheets and Docs tools can edit. '
        + 'The original is untouched.',
      inputSchema: {
        type: 'object',
        properties: {
          id: S_FILE_ID,
          name: { type: 'string', description: 'Name of the copy.' },
          folderId: { type: 'string', description: 'Folder for the copy (account:id).' },
          convert: { type: 'boolean', description: 'Make the copy a Google file. Default false.' },
          account: S_DRIVE_ACCOUNT,
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, file: S_FILE_OUT }, { required: ['fetchedAt', 'ok', 'file'] }),
      annotations: ANN.addRemote,
      audit: 'drive.file.copy',
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_drive_update_file',
      title: 'Rename or move a Drive file',
      description:
        'Rename, describe, star or move a file or folder, or replace the contents of a plain (non-Google) file. '
        + 'Edit a Sheet\'s cells with totem_drive_write_sheet and a Doc\'s text with totem_drive_edit_doc instead.',
      inputSchema: {
        type: 'object',
        properties: {
          id: S_FILE_ID,
          name: { type: 'string' },
          description: { type: 'string' },
          starred: { type: 'boolean' },
          moveTo: { type: 'string', description: 'Folder id (account:id) to move it into, out of its current folder.' },
          content: { type: 'string', description: 'New contents, for a plain file only.' },
          account: S_DRIVE_ACCOUNT,
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, file: S_FILE_OUT }, { required: ['fetchedAt', 'ok', 'file'] }),
      annotations: ANN.editRemote,
      audit: 'drive.file.update',
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_drive_trash',
      title: 'Trash or restore Drive files',
      description: 'Move files to Drive\'s Trash (kept 30 days), or with untrash:true bring them back. There is no permanent delete. Only with the owner\'s say-so.',
      inputSchema: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100, description: 'File ids as returned (account:id).' },
          untrash: { type: 'boolean', description: 'Restore instead. Default false.' },
          account: S_DRIVE_ACCOUNT,
        },
        required: ['ids'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, changed: S_NUM, trashed: S_BOOL, files: S_LIST(S_DRIVE_FILE) }, { required: ['fetchedAt', 'ok', 'changed'] }),
      annotations: ANN.editRemote,
      audit: 'drive.trash',
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_drive_get_sheet',
      title: 'Google Sheet tabs',
      description: 'A Google Sheet\'s tabs (title, sheetId, size, frozen rows), named ranges and time zone. Read this before writing so ranges name real tabs.',
      inputSchema: { type: 'object', properties: { id: S_FILE_ID, account: S_DRIVE_ACCOUNT }, required: ['id'], additionalProperties: false },
      outputSchema: out({
        id: S_STR, title: S_STR, timeZone: S_STR, url: S_STR,
        tabs: S_LIST('sheetId, title, index, hidden, rows, columns, frozenRows, frozenColumns.'),
        namedRanges: { type: 'array', items: S_STR },
      }, { required: ['fetchedAt', 'id', 'tabs'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_drive_read_sheet',
      title: 'Read Google Sheet cells',
      description:
        'Read cells from a Google Sheet. ranges are A1 notation: "\'Action Items\'!B4:G60", "Budget!A:A", a tab name for the whole tab, '
        + 'or a named range. No ranges reads the first tab. render: formatted (as shown), unformatted (raw numbers) or formula.',
      inputSchema: {
        type: 'object',
        properties: {
          id: S_FILE_ID,
          ranges: { type: 'array', items: { type: 'string' }, maxItems: 50 },
          render: { type: 'string', enum: ['formatted', 'unformatted', 'formula'], description: 'Default formatted.' },
          maxCells: { type: 'integer', minimum: 100, maximum: 200000, description: 'Cells returned across all ranges. Default 20000.' },
          account: S_DRIVE_ACCOUNT,
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({ id: S_STR, ranges: S_LIST('range, rows, values (rows of cells), truncated.') }, { required: ['fetchedAt', 'id', 'ranges'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_drive_write_sheet',
      title: 'Write Google Sheet cells',
      description:
        'Write cells in a Google Sheet, several ranges in one call. Values are entered as if typed (formulas, dates, '
        + 'percentages parse) unless raw:true. Overwrites only the cells given; write the narrowest range that does the job.',
      inputSchema: {
        type: 'object',
        properties: {
          id: S_FILE_ID,
          data: {
            type: 'array', minItems: 1, maxItems: 100,
            items: { type: 'object', properties: { range: { type: 'string', description: 'A1 range where the values start or fit, e.g. "\'Action Items\'!E12".' }, values: S_CELLS }, required: ['range', 'values'], additionalProperties: false },
          },
          raw: { type: 'boolean', description: 'Store values as literal text. Default false.' },
          account: S_DRIVE_ACCOUNT,
        },
        required: ['id', 'data'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, id: S_STR, updatedCells: S_NUM, updatedRows: S_NUM, updatedRanges: { type: 'array', items: S_STR } }, { required: ['fetchedAt', 'ok'] }),
      annotations: ANN.editRemote,
      audit: 'drive.sheet.write',
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_drive_append_sheet',
      title: 'Add Google Sheet rows',
      description: 'Add rows to the end of a table in a Google Sheet. range is the tab ("Action Items") or the table ("\'Action Items\'!B4:G"); new rows go after its last filled row.',
      inputSchema: {
        type: 'object',
        properties: { id: S_FILE_ID, range: { type: 'string' }, values: S_CELLS, raw: { type: 'boolean' }, account: S_DRIVE_ACCOUNT },
        required: ['id', 'range', 'values'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, id: S_STR, updatedRange: S_STR, updatedRows: S_NUM }, { required: ['fetchedAt', 'ok'] }),
      annotations: ANN.addRemote,
      audit: 'drive.sheet.append',
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_drive_clear_sheet',
      title: 'Clear Google Sheet cells',
      description: 'Empty the values in ranges of a Google Sheet, keeping formatting. Only with the owner\'s say-so for anything he wrote.',
      inputSchema: {
        type: 'object',
        properties: { id: S_FILE_ID, ranges: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 }, account: S_DRIVE_ACCOUNT },
        required: ['id', 'ranges'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, id: S_STR, clearedRanges: { type: 'array', items: S_STR } }, { required: ['fetchedAt', 'ok'] }),
      annotations: ANN.editRemote,
      audit: 'drive.sheet.clear',
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_drive_batch_update_sheet',
      title: 'Change a Google Sheet',
      description:
        'The Google Sheets API batchUpdate, for what cell values cannot do: add, rename, hide or delete tabs, insert or delete '
        + 'rows and columns, formatting, borders, sort, filters, data validation, conditional formats, merges. Each request is '
        + 'one Sheets API Request object, e.g. {"addSheet":{"properties":{"title":"Q4"}}}. Tabs are addressed by sheetId from totem_drive_get_sheet.',
      inputSchema: {
        type: 'object',
        properties: { id: S_FILE_ID, requests: { type: 'array', items: { type: 'object' }, minItems: 1, maxItems: 200 }, account: S_DRIVE_ACCOUNT },
        required: ['id', 'requests'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, id: S_STR, replies: S_LIST('One reply per request, as the Sheets API returns them.') }, { required: ['fetchedAt', 'ok'] }),
      annotations: { ...ANN.editRemote, idempotentHint: false },
      audit: 'drive.sheet.batch_update',
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_drive_edit_doc',
      title: 'Edit a Google Doc',
      description: 'Edit a Google Doc\'s text in one atomic batch: find-and-replace (every match), insert at the top, append at the end. Read it first with totem_drive_read_file.',
      inputSchema: {
        type: 'object',
        properties: {
          id: S_FILE_ID,
          replace: {
            type: 'array', maxItems: 100,
            items: { type: 'object', properties: { find: { type: 'string' }, with: { type: 'string' }, matchCase: { type: 'boolean', description: 'Default true.' } }, required: ['find', 'with'], additionalProperties: false },
          },
          prepend: { type: 'string', description: 'Text inserted at the very top.' },
          append: { type: 'string', description: 'Text added at the end. Start it with a newline for a new paragraph.' },
          account: S_DRIVE_ACCOUNT,
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, id: S_STR, replacements: { type: 'array', items: S_NUM, description: 'Matches changed, per replace entry.' }, url: S_STR }, { required: ['fetchedAt', 'ok'] }),
      annotations: { ...ANN.editRemote, idempotentHint: false },
      audit: 'drive.doc.edit',
      voice: { chat: true, live: true },
    },
  ],
}
