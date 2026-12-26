// The owner's other chats, for the rare turn that needs one, and a new chat in a project or
// folder (chat/thread-tools.ts, docs/chat.md → Other chats).
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const chats: ToolFamily = {
  id: 'chats',
  gateway: 'bridge',
  about: 'The owner\'s other Totem chats, via the Totem bridge',
  tools: [
    {
      name: 'totem_chats_list',
      title: 'List the owner\'s other chats',
      description:
        'The owner\'s other Totem chats: title, project or folder, whether one is running right now or waiting on him, '
        + 'whether it is settled or snoozed, and its last request and reply. Use ONLY when the owner refers to another chat '
        + '("the other thread", "another agent is working on this", "what we decided earlier") or when this turn clearly '
        + 'cannot be done well without context that lives in another chat. Do not call it by habit or to be thorough. '
        + 'Narrow it: pass this chat\'s id as exclude, the project id, and a query when you know the topic. Read one with totem_chats_read.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Topic words. Matches titles and every message (keyword search); best matches first.' },
          project: { type: 'string', description: 'A project id (its folders included), a folder id, or "home" for chats in no project. Omit for all chats.' },
          status: { type: 'string', enum: ['any', 'running', 'waiting', 'active'], description: 'running: a reply is being written now. waiting: finished and waiting on the owner. active: not settled or snoozed. Default any.' },
          exclude: { type: 'string', description: 'A chat id to leave out: pass your own chat\'s id.' },
          limit: { type: 'number', description: 'Max chats, 1-50. Default 15.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        total: { ...S_NUM, description: 'Chats that matched (threads is capped by limit).' },
        threads: S_LIST('id, title, project ("Project" or "Project / Folder", null for Home), projectId, updatedAt, messages, running, waitingOnOwner, shelf (active|snoozed|settled), lastRequest, lastReply, and matches (snippets) with a query.'),
      }, { required: ['fetchedAt', 'total', 'threads'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_chats_read',
      title: 'Read another chat',
      description:
        'Read one of the owner\'s other chats (an id from totem_chats_list or a chat search hit): its last messages, with '
        + 'the tools its agent used on each reply, so you can see what was decided or what a running chat is doing right now. '
        + 'Same rule as totem_chats_list: only when the owner points at that chat or this turn truly needs it. Read the end '
        + 'first; page back with from.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The chat id.' },
          last: { type: 'number', description: 'How many messages, 1-60. Default 12, from the end.' },
          from: { type: 'number', description: 'Start at this message index instead of the end (0 is the first message).' },
          maxChars: { type: 'number', description: 'Clip each message to this many characters, 200-20000. Default 3000.' },
          tools: { type: 'boolean', description: 'Include the one-line tool rows on each reply. Default true.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({
        id: S_STR, title: S_STR,
        project: { type: ['string', 'null'] },
        running: S_BOOL,
        messages: { ...S_NUM, description: 'Messages in the whole chat.' },
        from: { ...S_NUM, description: 'Index of the first message in transcript.' },
        transcript: S_LIST('index, role (user|assistant), at, content (clipped), status for an unfinished reply, tools (one line per tool call), attachments (names).'),
      }, { required: ['fetchedAt', 'id', 'transcript'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_chats_list_projects',
      title: 'List chat projects and folders',
      description:
        'The owner\'s chat projects and the folders inside each (id, name, how many chats). Use it to find where '
        + 'totem_chats_create should put a chat when you are not sure of a project\'s name.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: out({
        home: { ...S_OBJ, description: 'chats: how many chats are in no project.' },
        projects: S_LIST('id, name, chats, instructions (clipped), folders [{id, name, chats}].'),
      }, { required: ['fetchedAt', 'projects'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_chats_create',
      title: 'Make a chat',
      description:
        'Make a new chat in the owner\'s chat list, in a project or a folder inside one, for something he should pick up there '
        + '(a new ticket, a request that came in). The chat opens with your message, written as you, and waits on him; with start, '
        + 'it also starts working: start is sent as the chat\'s first request and an agent answers it in that chat right away. '
        + 'Pass key (e.g. the ticket number) so asking again for the same thing returns the chat already made instead of a second one. '
        + 'A folder that does not exist yet is made inside the project. Only make a chat when your job or the owner asks for one.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The chat\'s title, as the list shows it, e.g. "T20261022.0109 QuickBooks install for Adam".' },
          project: { type: 'string', description: 'A project or folder, by id or name (totem_chats_list_projects lists them). Omit, or "home", for no project.' },
          folder: { type: 'string', description: 'A folder inside project, by id or name. Made if no folder there has that name.' },
          message: { type: 'string', description: 'Markdown the chat opens with: what this is about and what you already know. Up to 20000 characters.' },
          start: { type: 'string', description: 'Optional. A request to start answering now in the new chat, e.g. "Look into this ticket and draft a first reply." Costs a full agent run.' },
          key: { type: 'string', description: 'What the chat is about, unique to it (a ticket number, an email id). A chat already made with this key is returned, not made again.' },
        },
        required: ['title', 'message'],
        additionalProperties: false,
      },
      outputSchema: out({
        id: S_STR, title: S_STR,
        project: { type: ['string', 'null'], description: '"Project" or "Project / Folder"; null for Home.' },
        projectId: { type: ['string', 'null'] },
        url: { ...S_STR, description: 'Dashboard path that opens the chat.' },
        created: { ...S_BOOL, description: 'False when a chat with this key already existed and is returned instead.' },
        folderCreated: S_BOOL, started: S_BOOL, running: S_BOOL,
      }, { required: ['fetchedAt', 'id', 'created', 'url'] }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      audit: 'chat.create',
      voice: { chat: (args) => !String(args?.start ?? '').trim(), live: true },
    },
  ],
}
