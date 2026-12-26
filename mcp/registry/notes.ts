// The Markdown notes repo: search, read, and append or create. On /mcp only.
import { ANN, S_BOOL, S_LIST, S_NUM, S_STR, out, type ToolFamily } from './tool.ts'

export const notes: ToolFamily = {
  id: 'notes',
  tools: [
    {
      name: 'totem_search_brain',
      title: 'Search notes',
      description:
        'Full-text search the owner\'s private Markdown "second brain" of notes. Returns matching notes '
        + 'with a snippet each — start here rather than guessing what he wrote, then call '
        + 'totem_read_note for the full text of anything relevant.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to search for, case-insensitive. Matches note contents and paths.' },
          limit: { type: 'number', description: 'Max notes to return, 1-50. Default 10.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      outputSchema: out({
        hits: S_LIST('Matches: path, and the matching line(s) with context.'),
        count: S_NUM,
        query: S_STR,
        truncated: { ...S_BOOL, description: 'True when more matches existed than were returned.' },
      }),
      annotations: ANN.readLocal,
      voice: { speaker: true, live: true },
    },
    {
      name: 'totem_read_note',
      title: 'Read a note',
      description:
        'Read one full note from the second brain by its repo-relative path, as returned by '
        + 'totem_search_brain (e.g. "projects/totem.md").',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Repo-relative path to a .md note.' } },
        required: ['path'],
        additionalProperties: false,
      },
      outputSchema: out({ path: S_STR, markdown: { ...S_STR, description: 'Full note contents.' } }, { required: ['fetchedAt', 'path', 'markdown'] }),
      annotations: ANN.readLocal,
      voice: { speaker: true, live: true },
    },
    {
      name: 'totem_write_note',
      title: 'Add to a note',
      description:
        'Add a Markdown note to the owner\'s second brain. Appends to the note, creating it if it does not '
        + 'exist. There is no way to overwrite or edit an existing note from here — that is deliberate, so '
        + 'do not tell him you replaced one. Search with totem_search_brain first so you extend the right '
        + 'note instead of creating a near-duplicate.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Repo-relative path ending in .md, e.g. "projects/totem.md". Folders are created as needed.' },
          markdown: { type: 'string', description: 'The Markdown to write. Required.' },
          mode: { type: 'string', enum: ['append', 'create'], description: 'append (default) adds to the note, creating it if absent. create refuses if the path already exists.' },
        },
        required: ['path', 'markdown'],
        additionalProperties: false,
      },
      outputSchema: out({
        path: S_STR,
        action: { ...S_STR, enum: ['created', 'appended'], description: 'Never "overwritten" — that is not possible through this tool.' },
        bytes: { ...S_NUM, description: 'Bytes of Markdown added.' },
      }, { required: ['fetchedAt', 'path', 'action'] }),
      annotations: ANN.appendLocal,
      audit: 'note.write',
      voice: { live: true },
    },
  ],
}
