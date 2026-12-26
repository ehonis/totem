// Messages, Contacts and Photos on the Mac the bridge runs on, listed only with
// APPLE_ENABLED on. Nothing here sends: propose_message stages an inbox item (docs/apple.md).
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const apple: ToolFamily = {
  id: 'apple',
  gateway: 'bridge',
  about: 'Apple Messages, Contacts and Photos, via the Totem bridge',
  gatewayInstructions: 'apple__* (when present) read the owner\'s Messages, Contacts and Photos on his Mac; apple__propose_message only drafts a message into '
    + 'his inbox, and he sends it himself.',
  tools: [
    {
      name: 'totem_apple_get_status',
      title: 'Apple data status',
      description:
        'Can Totem read the owner\'s Messages, Contacts and Photos on this Mac, and how much is there. Each '
        + 'source is ready, no-access (with the exact permission fix), or missing. Call this first if any other '
        + 'totem_apple_* tool fails.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: out({
        enabled: S_BOOL,
        state: { ...S_STR, description: 'ready, partial, no-access, error, off or unsupported.' },
        node: { ...S_STR, description: 'The node binary that needs Full Disk Access.' },
        sources: { ...S_OBJ, description: 'messages, contacts and photos: each with a state, counts when ready, and detail with the fix when not.' },
        detail: S_STR, sending: S_STR,
      }, { required: ['fetchedAt', 'state'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_apple_get_chats',
      title: 'Read Messages conversations',
      description:
        'The owner\'s Messages conversations (iMessage and SMS), most recent first: title (contact names '
        + 'resolved), participants, unread count and the last message. Filter by a name, number or group title '
        + 'with query. Pass a chat id to totem_apple_get_messages to read one.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Match a contact name, phone number, email or group name.' },
          limit: { type: 'number', description: 'Default 30, max 500.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({ chats: S_LIST('Conversations: id, guid, title, isGroup, service, participants, unread, last {at, fromMe, text}.') }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_apple_get_messages',
      title: 'Read a Messages conversation',
      description:
        'Read one conversation, oldest to newest: who said what and when, tapbacks folded onto the message they '
        + 'react to, and attachments by name and type. chat is a chat id from totem_apple_get_chats, or the phone '
        + 'number/email of a one-to-one conversation. For older history pass before = the id of the oldest message '
        + 'you have.',
      inputSchema: {
        type: 'object',
        properties: {
          chat: { type: ['string', 'number'], description: 'Chat id, chat guid, or the handle of a one-to-one chat. Required.' },
          limit: { type: 'number', description: 'Default 50, max 500.' },
          before: { type: 'number', description: 'Only messages older than this message id.' },
        },
        required: ['chat'],
        additionalProperties: false,
      },
      outputSchema: out({
        chat: { ...S_OBJ, description: 'The conversation, as in totem_apple_get_chats.' },
        chatId: S_NUM,
        messages: S_LIST('Oldest first: id, at, fromMe, sender, senderName, text, service, attachments, reactions.'),
        hasMore: { ...S_BOOL, description: 'Older messages exist; pass before = the first id.' },
      }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_apple_search_messages',
      title: 'Search Messages',
      description:
        'Find messages containing all of the given words, newest first, across every conversation or one. '
        + 'Each hit names its conversation (chatId) so you can read the context with totem_apple_get_messages.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words that must all appear (case-insensitive). Required.' },
          chat: { type: ['string', 'number'], description: 'Limit to one conversation.' },
          since: { type: 'string', description: 'ISO date or datetime; only messages on or after it.' },
          until: { type: 'string', description: 'ISO date or datetime; only messages before it.' },
          fromMe: { type: 'boolean', description: 'true: only what the owner sent; false: only what he received.' },
          limit: { type: 'number', description: 'Default 30, max 200.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      outputSchema: out({ results: S_LIST('Newest first: messageId, chatId, chat, at, fromMe, sender, text.') }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_apple_find_contacts',
      title: 'Find contacts',
      description: 'Look people up in the owner\'s Contacts by name, nickname, company, phone number or email. Returns their numbers and emails with labels.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Required.' },
          limit: { type: 'number', description: 'Default 10.' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      outputSchema: out({ contacts: S_LIST('People: name, nickname, organization, phones [{number, label}], emails [{address, label}].') }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_apple_search_photos',
      title: 'Search Photos',
      description:
        'Search the owner\'s Photos library, newest first. text uses Photos\' own search index: scene and object '
        + 'words ("dog", "beach", "sunset", "receipt"), places ("Yosemite", "Paris"), people and pets by name, '
        + 'holidays, seasons, and words visible in the picture. Words are ANDed; separate phrases with commas '
        + '("golden retriever, snow"). understoodAs shows what each word matched. Combine with person, album, '
        + 'place, a from/to date range, favorite, or kind. Use totem_apple_get_photo to see one.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What is in the photo, where, or who.' },
          person: { type: 'string', description: 'A named person or pet from Photos\' People album.' },
          album: { type: 'string', description: 'Album title (substring).' },
          place: { type: 'string', description: 'Place name Photos assigned (substring).' },
          from: { type: 'string', description: 'ISO date; taken on or after.' },
          to: { type: 'string', description: 'ISO date; taken on or before (a bare date includes that whole day).' },
          favorite: { type: 'boolean', description: 'true for favourites only.' },
          kind: { type: 'string', enum: ['photo', 'video', 'screenshot'] },
          limit: { type: 'number', description: 'Default 20, max 200.' },
          offset: { type: 'number', description: 'For paging.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        photos: S_LIST('Newest first: id, takenAt, kind, favorite, fileName, width, height, location, place, people.'),
        total: { ...S_NUM, description: 'Matches before limit/offset.' },
        understoodAs: { type: 'array', items: S_OBJ, description: 'Per search word: what Photos matched it to, and as what (scene, place, person…).' },
        note: S_STR,
      }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_apple_get_photo',
      title: 'Read one photo',
      description:
        'One photo or video in detail: when, where (coordinates and place), who is in it, its albums, and the '
        + 'labels Photos gave it. imagePath is a JPEG on this Mac you can open with your file or image tool to '
        + 'actually look at it; null when iCloud holds the only copy.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Photo id from totem_apple_search_photos. Required.' } },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({
        photo: { ...S_OBJ, description: 'Everything from search plus albums, labels, title and caption.' },
        imagePath: { type: ['string', 'null'], description: 'A JPEG on this Mac to open and look at, or null.' },
      }),
      annotations: ANN.readLocal,
      voice: { chat: true, live: true },
    },
    {
      name: 'totem_apple_get_photo_collections',
      title: 'Photos people and albums',
      description: 'The people and pets Photos has named (with how many photos each) and the owner\'s albums (with item counts). Use the names with totem_apple_search_photos.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: out({ people: S_LIST('Named people and pets: name, photos.'), albums: S_LIST('Albums: title, items.') }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_apple_propose_message',
      title: 'Draft a message (owner sends it)',
      description:
        'Draft an iMessage/SMS for the owner to send. This does NOT send it: it lands in his Totem inbox, where '
        + 'he reads it and taps Send himself (no approval session can send it for him). Give either chat (an '
        + 'existing conversation id, the way to reply in a group) or to (a phone number or email; find it with '
        + 'totem_apple_find_contacts). Write the text exactly as it should arrive, in his voice. Tell him it is '
        + 'waiting in the inbox.',
      inputSchema: {
        type: 'object',
        properties: {
          chat: { type: ['string', 'number'], description: 'Existing conversation id from totem_apple_get_chats.' },
          to: { type: 'string', description: 'Phone number, email, or a contact\'s exact name (refused if it is ambiguous), when there is no conversation to reply in.' },
          service: { type: 'string', enum: ['iMessage', 'SMS'], description: 'Only with to. Default iMessage.' },
          text: { type: 'string', description: 'The message, exactly as it should be sent. Required.' },
          why: { type: 'string', description: 'Why this message, in a sentence the owner reads before sending. Required.' },
        },
        required: ['text', 'why'],
        additionalProperties: false,
      },
      outputSchema: out({
        id: { ...S_STR, description: 'The inbox P-id.' },
        kind: S_STR, to: { ...S_STR, description: 'Who it is for, by name when known.' }, address: S_STR, status: S_STR,
        staged: S_BOOL,
        sent: { ...S_BOOL, description: 'Always false. Only the owner sends, from the inbox.' },
        nextStep: S_STR,
      }, { required: ['fetchedAt', 'id', 'staged', 'sent'] }),
      annotations: ANN.stageLocal,
      voice: { chat: true, live: true },
    },
  ],
}
