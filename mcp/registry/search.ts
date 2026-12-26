// Keyword search over notes, chats, tasks, lists and project/totem memory; no model involved
// (docs/search.md).
import { KINDS as SEARCH_KINDS } from '../../search/sources.ts'
import { ANN, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const search: ToolFamily = {
  id: 'search',
  gateway: 'bridge',
  about: 'Totem search across memory, chats, tasks and lists, via the Totem bridge',
  tools: [
    {
      name: 'totem_search_find',
      title: 'Search everything',
      description:
        'Keyword search across everything Totem holds: the owner\'s memory notes (the brain), '
        + 'past chats, tasks, lists, chat-project memory and totem memory. Ranked (BM25, stemmed, prefix '
        + 'matching), no model involved, so it is the cheap first step for "where did I mention X" or "what do I know '
        + 'about X". Returns snippets with the matched words in [brackets]; read a hit in full with totem_search_read.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Plain words. Every word must match; if none has them all, any word does and `loose` is true.' },
          kinds: { type: 'array', items: { type: 'string', enum: SEARCH_KINDS }, description: 'Only these kinds. "note" is the memory notes. Omit for everything.' },
          limit: { type: 'number', description: 'Max results, 1-50. Default 10.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      outputSchema: out({
        query: S_STR,
        total: { ...S_NUM, description: 'Matches across every kind (results is capped by limit).' },
        loose: { type: 'boolean', description: 'True when no result had every word, so these match any of them.' },
        counts: { ...S_OBJ, description: 'Matches per kind.' },
        results: S_LIST('id (pass to totem_search_read), kind, title, snippet with matches in [brackets], date, location.'),
      }, { required: ['fetchedAt', 'query', 'results', 'total'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_search_read',
      title: 'Read a search result',
      description: 'One totem_search_find result in full (a note section, a chat message, a task with its notes, a list with its items), by the id totem_search_find returned.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'A result id from totem_search_find, e.g. "note:personal/watches.md#5".' } },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({
        id: S_STR, kind: S_STR, title: S_STR,
        date: { type: ['string', 'null'] },
        location: { ...S_STR, description: 'Where it lives, e.g. "brain/personal/watches.md, line 5".' },
        body: { ...S_STR, description: 'The full text.' },
      }, { required: ['fetchedAt', 'id', 'kind', 'body'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
  ],
}
