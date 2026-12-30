// Messages (iMessage and SMS), read-only from the Messages app's chat.db.
//
// Everything here is SELECTs on a database the Messages app owns and writes
// continuously (WAL mode), so it is opened read-only per call and closed again:
// a long-lived handle would pin an old WAL snapshot. Sending is not here; see
// send.ts.
//
// Shapes worth knowing:
//   - Dates are nanoseconds since 2001-01-01 (seconds on rows from before High
//     Sierra). APPLE_MS converts either to Unix milliseconds in SQL. Never select a
//     raw date column: nanoseconds overflow a JS number and node:sqlite throws.
//   - `message.text` is usually NULL on current macOS; the text lives in
//     `attributedBody` (see typedstream.ts). Search therefore cannot be a SQL
//     LIKE: it decodes bodies into an in-memory index once, then only new rows.
//   - A tapback ("Loved …") is its own row with associated_message_type
//     2000–2007 (3000–3007 removes one) pointing at its target's guid as
//     "p:<part>/<guid>". 2006 is any emoji (associated_message_emoji), 2007 a
//     sticker. Threads fold them onto the message they react to.
//   - Columns come and go between macOS releases, so every newer one is read
//     through col(), which selects NULL when the column does not exist.
//   - A link preview is a URL balloon: payload_data is an NSKeyedArchiver plist
//     (bplist.ts) and its image and icon are the message's
//     .pluginPayloadAttachment files, by index.

import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, parse as parsePath, resolve as resolvePath } from 'node:path'
import { decodeAttributedBody } from './typedstream.ts'
import { parseBplist, unarchive } from './bplist.ts'

const APPLE_EPOCH_MS = 978307200000
const APPLE_MS = (col) => `((CASE WHEN ${col} > 100000000000 THEN ${col} / 1000000 ELSE ${col} * 1000 END) + ${APPLE_EPOCH_MS})`

const TAPBACKS = { 2000: 'loved', 2001: 'liked', 2002: 'disliked', 2003: 'laughed at', 2004: 'emphasized', 2005: 'questioned', 2006: 'reacted to', 2007: 'reacted with a sticker to' }
export const TAPBACK_TYPES = { 2000: 'love', 2001: 'like', 2002: 'dislike', 2003: 'laugh', 2004: 'emphasize', 2005: 'question', 2006: 'emoji', 2007: 'sticker' }
const isTapback = (amt) => amt >= 2000 && amt < 4000
const tapbackVerb = (amt, emoji) => (amt % 1000 === 6 && emoji ? `reacted ${emoji} to` : TAPBACKS[2000 + (amt % 1000)] || 'reacted to')
const URL_BALLOON = 'com.apple.messages.URLBalloonProvider'

// What an iMessage-app balloon is, for a placeholder Totem can draw (it cannot
// draw the app itself): polls, Apple Cash, Check In, games and the rest.
export function balloonKind(bundle) {
  const b = String(bundle || '')
  if (!b || b === URL_BALLOON) return null
  if (/poll/i.test(b)) return 'Poll'
  if (/PassbookUIService|Apple.?Pay|Cash/i.test(b)) return 'Apple Cash'
  if (/SafetyMonitor|CheckIn/i.test(b)) return 'Check In'
  if (/findmy|location/i.test(b)) return 'Location'
  if (/DigitalTouch/i.test(b)) return 'Digital Touch'
  if (/Handwriting/i.test(b)) return 'Handwritten message'
  if (/gamepigeon|game/i.test(b)) return 'Game'
  if (/Music/i.test(b)) return 'Music'
  return 'iMessage app'
}
const isPluginPayload = (name) => /\.pluginPayloadAttachment$/i.test(name || '')

export function messageText(row) {
  const raw = row.text || decodeAttributedBody(row.attributedBody) || ''
  // U+FFFC stands in for an inline attachment; the attachment list carries it.
  return raw.replace(/\uFFFC/g, '').trim()
}

// "p:0/GUID" or "bp:GUID" → "GUID"
const targetGuid = (assoc) => String(assoc || '').replace(/^(?:p:\d+\/|bp:)/, '')
const targetPart = (assoc) => { const m = /^p:(\d+)\//.exec(String(assoc || '')); return m ? Number(m[1]) : 0 }

// "Maya" for Maya Chen; a name that is a number or one word stays whole.
const firstName = (name) => (name && !/^[+\d(]/.test(name) ? name.split(/\s+/)[0] : name || null)
const clip = (text, n = 60) => { const t = String(text || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t }

// What a group-event row (item_type 1–3) says, as Messages words it.
// (item_type, group_action_type) pairs per imessage-exporter's GroupAction.
export function groupEvent({ itemType, action, title, actor, other }: { itemType?: number; action?: number; title?: string; actor?: string; other?: string }) {
  if (itemType === 1 && action === 0) return other ? `${actor} added ${other} to the conversation.` : null
  if (itemType === 1 && action === 1) return other ? `${actor} removed ${other} from the conversation.` : null
  if (itemType === 2) return title ? `${actor} named the conversation “${title}”.` : `${actor} removed the name from the conversation.`
  if (itemType === 3 && action === 0) return `${actor} left the conversation.`
  if (itemType === 3 && action === 1) return `${actor} changed the group photo.`
  if (itemType === 3 && action === 2) return `${actor} removed the group photo.`
  if (itemType === 3 && (action === 4 || action === 5)) return `${actor} changed the chat background.`
  if (itemType === 3 && action === 6) return `${actor} removed the chat background.`
  return null
}

// A URL balloon's card: title, summary, site and which plugin attachment holds
// the image and the icon. Null for anything that does not parse.
export function linkPreview(payload) {
  const meta = unarchive(payload)?.richLinkMetadata
  if (!meta || typeof meta !== 'object') return null
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const url = str(meta.URL) || str(meta.originalURL)
  if (!url || !/^https?:\/\//i.test(url)) return null
  const index = (img) => (img && Number.isInteger(img.richLinkImageAttachmentSubstituteIndex) ? img.richLinkImageAttachmentSubstituteIndex : null)
  const spec = meta.specialization2 && typeof meta.specialization2 === 'object' ? meta.specialization2 : null
  let host = null
  try { host = new URL(url).hostname.replace(/^www\./, '') } catch {}
  return {
    url,
    title: str(meta.title) || str(spec?.episodeName) || str(spec?.name) || null,
    summary: str(meta.summary),
    site: str(meta.siteName) || str(spec?.podcastName) || str(spec?.artist) || host,
    imageIndex: index(meta.image) ?? index(spec?.artwork),
    iconIndex: index(meta.icon),
  }
}

export function expandHome(path, home = homedir()) {
  return path && path.startsWith('~/') ? `${home}${path.slice(1)}` : path
}

const EXT_MIME = {
  heic: 'image/heic', heif: 'image/heif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', tiff: 'image/tiff', tif: 'image/tiff',
  mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', caf: 'audio/x-caf', m4a: 'audio/x-m4a', mp3: 'audio/mpeg', amr: 'audio/amr', pdf: 'application/pdf', vcf: 'text/vcard',
}
// mime_type is often NULL (stickers, voice notes, plugin payloads): fall back on the name.
export function attachmentMime(row) {
  if (row.mime) return row.mime
  const ext = /\.([a-z0-9]+)$/i.exec(row.name || row.filename || '')?.[1]?.toLowerCase()
  return (ext && EXT_MIME[ext]) || null
}

// Groups and SMS have no read receipts.
const RECEIPT_SERVICES = new Set(['iMessage', 'RCS'])

export function createMessages({ file, contacts = null, home = homedir(), state = null }: { file?: string; contacts?: any; home?: string; state?: any } = {}) {
  const searchIndex = { rows: new Map(), maxRowid: 0 }
  // Which optional columns this chat.db has, per table; read once per process.
  const columnCache = new Map()

  function withDb(fn) {
    const db = new DatabaseSync(file, { readOnly: true })
    try { return fn(db) } finally { db.close() }
  }

  function columns(db, table) {
    if (!columnCache.has(table)) columnCache.set(table, new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)))
    return columnCache.get(table)
  }
  // `m.date_edited` if the column exists, else NULL, aliased either way.
  const col = (db, table, alias, name, as = name, wrap = null) => (columns(db, table).has(name) ? `${wrap ? wrap(`${alias}.${name}`) : `${alias}.${name}`} ${as}` : `NULL ${as}`)

  const nameFor = (handle) => (handle ? contacts?.nameFor(handle) || null : null)
  const hasPhoto = (handle) => !!(handle && contacts?.hasPhoto?.(handle))

  function participants(db, chatIds) {
    if (!chatIds.length) return new Map()
    const rows = db.prepare(`
      SELECT chj.chat_id chatId, h.id handle
      FROM chat_handle_join chj JOIN handle h ON h.ROWID = chj.handle_id
      WHERE chj.chat_id IN (${chatIds.map(() => '?').join(',')})
    `).all(...chatIds)
    const out = new Map()
    for (const r of rows) {
      if (!out.has(r.chatId)) out.set(r.chatId, [])
      const list = out.get(r.chatId)
      // The same person over iMessage and SMS is one participant.
      if (list.some((p) => p.handle === r.handle)) continue
      list.push({ handle: r.handle, name: nameFor(r.handle), photo: hasPhoto(r.handle) })
    }
    return out
  }

  function chatTitle(chat, people) {
    if (chat.name) return chat.name
    const named = people.map((p) => p.name || p.handle)
    if (named.length) return named.join(', ')
    return nameFor(chat.ident) || chat.ident
  }

  // The group's own photo: chat.properties names an attachment by guid.
  function groupPhotoGuid(props) {
    const p = props ? parseBplist(props) : null
    return p && typeof p.groupPhotoGuid === 'string' && p.groupPhotoGuid ? p.groupPhotoGuid : null
  }

  // The conversation's own Send Read Receipts switch, when he has set one there.
  function ownReceipts(props) {
    const v = props ? parseBplist(props)?.EnableReadReceiptForChat : undefined
    return v === undefined || v === null ? undefined : !!v
  }

  // The list's second line, as Messages writes it.
  function previewFor(row, target) {
    const who = row.fromMe ? 'You' : (nameFor(row.handle) || row.handle || 'Someone')
    if (isTapback(row.amt)) {
      const first = row.fromMe ? 'You' : firstName(nameFor(row.handle)) || row.handle || 'Someone'
      const quoted = target ? (messageText(target) ? `“${clip(messageText(target), 50)}”` : target.att ? 'an attachment' : 'a message') : 'a message'
      return `${first} ${tapbackVerb(row.amt, row.emoji)} ${quoted}`
    }
    if (row.itemType >= 1 && row.itemType <= 3) {
      return groupEvent({ itemType: row.itemType, action: row.groupAction, title: row.groupTitle, actor: who, other: row.otherName }) || ''
    }
    const text = messageText(row)
    if (row.retracted) return row.fromMe ? 'You unsent a message' : `${who} unsent a message`
    if (text) return text
    if (row.audio) return 'Voice message'
    if (row.balloon === URL_BALLOON) return 'Link'
    if (balloonKind(row.balloon)) return balloonKind(row.balloon)
    if (row.att) {
      const mime = row.attMime || ''
      return mime.startsWith('image/') ? 'Photo' : mime.startsWith('video/') ? 'Video' : mime.startsWith('audio/') ? 'Audio' : 'Attachment'
    }
    return ''
  }

  // What the latest row's first file is, for "Photo" / "Video" in the list.
  function firstFileKinds(db, rows) {
    const ids = rows.filter((r) => r.att && !messageText(r)).map((r) => r.mid)
    if (!ids.length) return
    const kinds = new Map()
    for (const a of db.prepare(`SELECT maj.message_id mid, a.mime_type mime, a.transfer_name name, a.filename FROM message_attachment_join maj
      JOIN attachment a ON a.ROWID = maj.attachment_id WHERE maj.message_id IN (${ids.map(() => '?').join(',')})`).all(...ids)) {
      if (!kinds.has(a.mid) && !isPluginPayload(a.name || a.filename)) kinds.set(a.mid, attachmentMime(a))
    }
    for (const r of rows) if (kinds.has(r.mid)) r.attMime = kinds.get(r.mid)
  }

  // Unread incoming messages per chat, as ROWIDs, so the ones the owner has
  // seen in Totem can be left out. One query for every chat.
  function unreadRows(db, chatIds) {
    if (!chatIds.length) return new Map()
    const out = new Map()
    // Driven from message's is_read index, not from each chat's rows.
    const want = new Set(chatIds)
    for (const r of db.prepare(`
      SELECT u.chat_id chatId, um.ROWID id FROM message um JOIN chat_message_join u ON u.message_id = um.ROWID
      WHERE um.is_read = 0 AND um.is_from_me = 0 AND (um.associated_message_type = 0 OR um.associated_message_type IS NULL)
        ${columns(db, 'message').has('item_type') ? 'AND (um.item_type = 0 OR um.item_type IS NULL)' : ''}
    `).all()) {
      if (!want.has(r.chatId)) continue
      if (!out.has(r.chatId)) out.set(r.chatId, [])
      out.get(r.chatId).push(r.id)
    }
    return out
  }

  function shapeChat(row, people, target = null, unread = []) {
    const seen = state?.seenThrough(row.guid) || 0
    const count = unread.filter((id) => id > seen).length
    const isGroup = people.length > 1 || String(row.guid).includes(';+;')
    const receipts = ownReceipts(row.props)
    return {
      id: row.id,
      guid: row.guid,
      title: chatTitle(row, people),
      isGroup,
      service: row.service,
      identifier: row.ident,
      participants: people,
      photo: isGroup ? !!groupPhotoGuid(row.props) : people.length === 1 && people[0].photo,
      unread: count,
      // Messages itself still has it unread, in a conversation that sends read receipts.
      ...(unread.length && !isGroup && RECEIPT_SERVICES.has(row.service) && receipts !== false ? { receiptDue: true } : {}),
      ...(receipts ? { receiptsOn: true } : {}),
      markedUnread: !!state?.isMarkedUnread(row.guid),
      pinned: state ? state.pins().includes(row.guid) : false,
      lastId: row.mid || null,
      last: row.mid ? {
        at: new Date(row.at).toISOString(),
        fromMe: !!row.fromMe,
        sender: row.fromMe ? 'Me' : nameFor(row.handle) || row.handle || null,
        kind: isTapback(row.amt) ? 'tapback' : row.itemType >= 1 && row.itemType <= 3 ? 'event' : row.audio ? 'audio' : row.balloon === URL_BALLOON ? 'link' : !messageText(row) && row.att ? 'attachment' : 'text',
        text: previewFor(row, target),
      } : null,
    }
  }

  // Each chat's latest row, from chat_message_join's (chat_id, message_date)
  // index alone. `oneChat` narrows it to one chat and skips removed tapbacks,
  // for the rare chat whose newest row is one (a 3xxx row is not news).
  function chatSelect(db, { oneChat = false } = {}) {
    const last = oneChat
      ? `SELECT j.chat_id, j.message_id FROM chat_message_join j JOIN message lm ON lm.ROWID = j.message_id
          WHERE j.chat_id = ? AND NOT (lm.associated_message_type >= 3000 AND lm.associated_message_type < 4000)
          ORDER BY j.message_date DESC, j.message_id DESC LIMIT 1`
      : `SELECT chat_id, message_id FROM (
          SELECT chat_id, message_id, ROW_NUMBER() OVER (PARTITION BY chat_id ORDER BY message_date DESC, message_id DESC) rn
          FROM chat_message_join
        ) WHERE rn = 1`
    return `
    SELECT c.ROWID id, c.guid, c.chat_identifier ident, c.display_name name, c.service_name service, ${col(db, 'chat', 'c', 'properties', 'props')},
      m.ROWID mid, m.is_from_me fromMe, m.text, m.attributedBody, ${APPLE_MS('m.date')} at, h.id handle,
      m.cache_has_attachments att, m.associated_message_type amt, m.associated_message_guid assoc,
      ${col(db, 'message', 'm', 'associated_message_emoji', 'emoji')}, ${col(db, 'message', 'm', 'item_type', 'itemType')},
      ${col(db, 'message', 'm', 'group_action_type', 'groupAction')}, ${col(db, 'message', 'm', 'group_title', 'groupTitle')},
      ${col(db, 'message', 'm', 'other_handle', 'otherHandle')}, ${col(db, 'message', 'm', 'balloon_bundle_id', 'balloon')},
      ${col(db, 'message', 'm', 'is_audio_message', 'audio')}, ${col(db, 'message', 'm', 'date_retracted', 'retracted', (x) => `(${x} > 0)`)}
    FROM chat c
    JOIN (${last}) last ON last.chat_id = c.ROWID
    JOIN message m ON m.ROWID = last.message_id
    LEFT JOIN handle h ON h.ROWID = m.handle_id`
  }

  // The list's rows, with any chat whose newest row is a removed tapback read
  // again for the row before it.
  function latestRows(db, where = '', args = []) {
    const rows = db.prepare(`${chatSelect(db)} ${where} ORDER BY m.date DESC`).all(...args)
    const oneChat = db.prepare(`${chatSelect(db, { oneChat: true })}`)
    return rows.map((r) => (r.amt >= 3000 && r.amt < 4000 ? oneChat.get(r.id) || r : r))
  }

  // For tapback previews: the messages the latest rows react to.
  function tapbackTargets(db, rows) {
    const guids = [...new Set(rows.filter((r) => isTapback(r.amt) && r.assoc).map((r) => targetGuid(r.assoc)))]
    if (!guids.length) return new Map()
    const found = db.prepare(`SELECT guid, text, attributedBody, cache_has_attachments att FROM message WHERE guid IN (${guids.map(() => '?').join(',')})`).all(...guids)
    return new Map(found.map((r) => [r.guid, r]))
  }

  function handleById(db, ids) {
    const want = [...new Set(ids.filter((x) => x))]
    if (!want.length) return new Map()
    return new Map(db.prepare(`SELECT ROWID id, id handle FROM handle WHERE ROWID IN (${want.map(() => '?').join(',')})`).all(...want).map((r) => [r.id, r.handle]))
  }

  function decorateEvents(db, rows) {
    const others = handleById(db, rows.filter((r) => r.itemType === 1).map((r) => r.otherHandle))
    for (const r of rows) {
      if (r.itemType === 1) { const h = others.get(r.otherHandle); r.otherName = h ? nameFor(h) || h : null }
    }
  }

  function listChats({ limit = 50, query = '' } = {}) {
    return withDb((db) => {
      const rows = latestRows(db).sort((a, b) => b.at - a.at)
      decorateEvents(db, rows)
      firstFileKinds(db, rows)
      const people = participants(db, rows.map((r) => r.id))
      const targets = tapbackTargets(db, rows)
      const unread = unreadRows(db, rows.map((r) => r.id))
      let chats = rows.map((r) => shapeChat(r, people.get(r.id) || [], r.assoc ? targets.get(targetGuid(r.assoc)) : null, unread.get(r.id)))
      const q = String(query || '').trim().toLowerCase()
      if (q) {
        chats = chats.filter((c) => c.title.toLowerCase().includes(q)
          || c.identifier.toLowerCase().includes(q)
          || c.participants.some((p) => p.handle.toLowerCase().includes(q) || (p.name || '').toLowerCase().includes(q)))
      }
      return chats.slice(0, Math.max(1, Math.min(500, Number(limit) || 50)))
    })
  }

  // A chat by ROWID, guid, or the handle of a one-to-one conversation.
  function resolveChat(db, ref) {
    const r = String(ref ?? '').trim()
    if (!r) return null
    const byId = /^\d+$/.test(r) ? db.prepare('SELECT ROWID id FROM chat WHERE ROWID = ?').get(Number(r)) : null
    if (byId) return byId.id
    const byGuid = db.prepare('SELECT ROWID id FROM chat WHERE guid = ? OR chat_identifier = ?').get(r, r)
    return byGuid ? byGuid.id : null
  }

  function getChat(ref) {
    return withDb((db) => {
      const id = resolveChat(db, ref)
      if (!id) return null
      const row = latestRows(db, 'WHERE c.ROWID = ?', [id])[0]
      if (!row) {
        const bare = db.prepare(`SELECT ROWID id, guid, chat_identifier ident, display_name name, service_name service, ${col(db, 'chat', 'chat', 'properties', 'props')} FROM chat WHERE ROWID = ?`).get(id)
        return bare ? shapeChat(bare, participants(db, [id]).get(id) || []) : null
      }
      decorateEvents(db, [row])
      firstFileKinds(db, [row])
      const targets = tapbackTargets(db, [row])
      return shapeChat(row, participants(db, [id]).get(id) || [], row.assoc ? targets.get(targetGuid(row.assoc)) : null, unreadRows(db, [id]).get(id))
    })
  }

  // Every attachment of these messages, in the order Messages shows them, with
  // the link-preview payload files kept apart (they are the card's pictures).
  function attachmentsFor(db, ids) {
    if (!ids.length) return new Map()
    const rows = db.prepare(`
      SELECT maj.message_id mid, a.ROWID id, a.filename, a.mime_type mime, a.transfer_name name, a.total_bytes bytes, a.is_sticker sticker,
        ${col(db, 'attachment', 'a', 'hide_attachment', 'hidden')}
      FROM message_attachment_join maj JOIN attachment a ON a.ROWID = maj.attachment_id
      WHERE maj.message_id IN (${ids.map(() => '?').join(',')})
      ORDER BY maj.message_id, a.ROWID
    `).all(...ids)
    const out = new Map()
    for (const r of rows) {
      if (!out.has(r.mid)) out.set(r.mid, { files: [], plugin: [] })
      const entry = out.get(r.mid)
      if (isPluginPayload(r.name || r.filename)) { entry.plugin.push(r.id); continue }
      if (r.hidden) continue
      // Not downloaded yet (Messages in iCloud keeps older files in the cloud).
      entry.files.push({ id: r.id, name: r.name || null, mime: attachmentMime(r), bytes: r.bytes || 0, sticker: !!r.sticker, ...whereFor(r) })
    }
    return out
  }

  // Newest `limit` messages of a chat (or older than message `before`), returned
  // oldest-first so a reader sees them in order. `around` instead returns the
  // messages around one (a search hit, a reply's original): up to `limit` from
  // it back, and everything after it up to 300, with hasNewer if there is more.
  function getMessages(ref, { limit = 50, before = null, around = null, thread = null } = {}) {
    return withDb((db) => {
      const chatId = resolveChat(db, ref)
      if (!chatId) return null
      const lim = Math.max(1, Math.min(500, Number(limit) || 50))
      const c = (name, as = name, wrap?) => col(db, 'message', 'm', name, as, wrap)
      const select = `
        SELECT m.ROWID id, m.guid, m.is_from_me fromMe, m.text, m.attributedBody, ${APPLE_MS('m.date')} at,
          m.service, m.cache_has_attachments att, m.associated_message_type amt, m.associated_message_guid assoc,
          m.is_read isRead, ${APPLE_MS('m.date_read')} readAt, (m.date_read > 0) hasRead, m.error, h.id handle,
          ${c('date_delivered', 'deliveredAt', APPLE_MS)}, ${c('date_delivered', 'hasDelivered', (x) => `(${x} > 0)`)},
          ${c('thread_originator_guid', 'replyGuid')}, ${c('date_edited', 'edited', (x) => `(${x} > 0)`)},
          ${c('date_retracted', 'retracted', (x) => `(${x} > 0)`)}, ${c('message_summary_info', 'summary')},
          ${c('item_type', 'itemType')}, ${c('group_action_type', 'groupAction')}, ${c('group_title', 'groupTitle')},
          ${c('other_handle', 'otherHandle')}, ${c('balloon_bundle_id', 'balloon')}, ${c('is_audio_message', 'audio')},
          ${c('expressive_send_style_id', 'effect')}, ${c('was_downgraded', 'downgraded')}
        FROM chat_message_join cmj
        JOIN message m ON m.ROWID = cmj.message_id
        LEFT JOIN handle h ON h.ROWID = m.handle_id
        WHERE cmj.chat_id = ? AND (m.associated_message_type = 0 OR m.associated_message_type IS NULL)`
      let rows
      let hasMore
      let hasNewer = false
      // A reply thread: the original and every reply to it, oldest first.
      if (thread && columns(db, 'message').has('thread_originator_guid')) {
        rows = db.prepare(`${select} AND (m.guid = ? OR m.thread_originator_guid = ?) ORDER BY m.date ASC LIMIT 500`).all(chatId, String(thread), String(thread))
        hasMore = false
      }
      const anchor = rows ? null : around ? db.prepare('SELECT 1 ok FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID WHERE m.ROWID = ? AND j.chat_id = ?').get(Number(around), chatId) : null
      if (rows) {
        // (a thread, read above)
      } else if (anchor) {
        const older = db.prepare(`${select} AND m.date <= (SELECT date FROM message WHERE ROWID = ?) ORDER BY m.date DESC LIMIT ?`).all(chatId, Number(around), lim)
        const newer = db.prepare(`${select} AND m.date > (SELECT date FROM message WHERE ROWID = ?) ORDER BY m.date ASC LIMIT 301`).all(chatId, Number(around))
        hasMore = older.length === lim
        hasNewer = newer.length > 300
        rows = [...older.reverse(), ...newer.slice(0, 300)]
      } else {
        rows = db.prepare(`${select} ${before ? 'AND m.date < (SELECT date FROM message WHERE ROWID = ?)' : ''} ORDER BY m.date DESC LIMIT ?`)
          .all(...(before ? [chatId, Number(before), lim] : [chatId, lim]))
        hasMore = rows.length === lim
        rows.reverse()
      }
      decorateEvents(db, rows)

      const guids = rows.map((r) => r.guid)
      const reactions = new Map()
      const replyCounts = new Map()
      if (guids.length) {
        // Targets are written "p:<part>/<guid>" or "bp:<guid>"; matching the exact
        // forms (not LIKE '%guid') lets SQLite use the column's index.
        const forms = []
        for (const g of guids) { forms.push(`bp:${g}`); for (let p = 0; p < 10; p++) forms.push(`p:${p}/${g}`) }
        const taps = db.prepare(`
          SELECT m.ROWID id, m.associated_message_guid assoc, m.associated_message_type amt, m.is_from_me fromMe, h.id handle, ${c('associated_message_emoji', 'emoji')}
          FROM chat_message_join cmj JOIN message m ON m.ROWID = cmj.message_id LEFT JOIN handle h ON h.ROWID = m.handle_id
          WHERE cmj.chat_id = ? AND m.associated_message_type >= 2000 AND m.associated_message_type < 4000
            AND m.associated_message_guid IN (${forms.map(() => '?').join(',')})
          ORDER BY m.date ASC
        `).all(chatId, ...forms)
        // A sticker tapback's picture is the tapback row's own attachment.
        const stickerIds = new Map()
        const stickerRows = taps.filter((t) => t.amt === 2007).map((t) => t.id)
        if (stickerRows.length) {
          for (const r of db.prepare(`SELECT maj.message_id mid, maj.attachment_id aid FROM message_attachment_join maj WHERE maj.message_id IN (${stickerRows.map(() => '?').join(',')})`).all(...stickerRows)) stickerIds.set(r.mid, r.aid)
        }
        // A 3xxx row withdraws the matching 2xxx from the same person. A person
        // has one tapback per message part: a new one replaces their last.
        for (const t of taps) {
          const target = targetGuid(t.assoc)
          const who = t.fromMe ? 'me' : t.handle
          const part = targetPart(t.assoc)
          const list = reactions.get(target) || []
          const code = 2000 + (t.amt % 1000)
          const rest = list.filter((x) => !(x.who === who && x.part === part))
          if (t.amt < 3000) rest.push({ who, code, emoji: code === 2006 ? t.emoji || null : null, part, sticker: stickerIds.get(t.id) || null })
          else {
            // A removal of something else leaves the current one alone.
            const kept = list.find((x) => x.who === who && x.part === part && x.code !== code)
            if (kept) rest.push(kept)
          }
          reactions.set(target, rest)
        }
        if (columns(db, 'message').has('thread_originator_guid')) {
          for (const r of db.prepare(`SELECT thread_originator_guid g, COUNT(*) n FROM message WHERE thread_originator_guid IN (${guids.map(() => '?').join(',')}) GROUP BY 1`).all(...guids)) {
            replyCounts.set(r.g, r.n)
          }
        }
      }

      // What each reply answers, even when that message is outside this page.
      const replyGuids = [...new Set(rows.map((r) => r.replyGuid).filter(Boolean))]
      const originals = new Map()
      if (replyGuids.length) {
        for (const o of db.prepare(`
          SELECT m.ROWID id, m.guid, m.is_from_me fromMe, m.text, m.attributedBody, m.cache_has_attachments att, h.id handle
          FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id WHERE m.guid IN (${replyGuids.map(() => '?').join(',')})
        `).all(...replyGuids)) originals.set(o.guid, o)
      }
      const atts = attachmentsFor(db, [...rows.filter((r) => r.att).map((r) => r.id), ...[...originals.values()].filter((o) => o.att).map((o) => o.id)])

      const messages = []
      for (const r of rows) {
        const who = r.fromMe ? 'You' : nameFor(r.handle) || r.handle || 'Someone'
        if (r.itemType && r.itemType !== 0) {
          const text = r.itemType <= 3 ? groupEvent({ itemType: r.itemType, action: r.groupAction, title: r.groupTitle, actor: who, other: r.otherName }) : null
          if (text) {
            messages.push({ id: r.id, guid: r.guid, at: new Date(r.at).toISOString(), fromMe: !!r.fromMe, sender: r.fromMe ? 'me' : r.handle || null, senderName: r.fromMe ? 'Me' : nameFor(r.handle) || r.handle || null, text: '', service: r.service, attachments: [], reactions: [], event: text })
            continue
          }
          // A row of a kind with no words of its own (FaceTime, a kept message) is
          // skipped; one that carries text or a file is shown like any message.
          if (!messageText(r) && !r.att) continue
        }
        const a = atts.get(r.id) || { files: [], plugin: [] }
        const summary = r.summary ? parseBplist(r.summary) : null
        const unsent = !!r.retracted || (Array.isArray(summary?.rp) && summary.rp.length > 0 && !messageText(r) && !a.files.length)
        let link = null
        if (r.balloon === URL_BALLOON) {
          const raw = db.prepare('SELECT payload_data p FROM message WHERE ROWID = ?').get(r.id)?.p
          const card = raw ? linkPreview(raw) : null
          if (card) {
            link = {
              url: card.url, title: card.title, summary: card.summary, site: card.site,
              imageId: card.imageIndex !== null ? a.plugin[card.imageIndex] ?? null : null,
              iconId: card.iconIndex !== null ? a.plugin[card.iconIndex] ?? null : null,
            }
          }
        }
        let text = messageText(r)
        // A link balloon's text is the URL the card already shows.
        if (link && text.trim() === link.url) text = ''
        const original = r.replyGuid ? originals.get(r.replyGuid) : null
        const origAtt = original ? (atts.get(original.id)?.files || [])[0] : null
        messages.push({
          id: r.id,
          guid: r.guid,
          at: new Date(r.at).toISOString(),
          fromMe: !!r.fromMe,
          sender: r.fromMe ? 'me' : r.handle || null,
          senderName: r.fromMe ? 'Me' : nameFor(r.handle) || r.handle || null,
          text: unsent ? '' : text,
          service: r.service,
          attachments: unsent ? [] : a.files,
          reactions: (reactions.get(r.guid) || []).map((x) => ({
            by: x.who === 'me' ? 'Me' : nameFor(x.who) || x.who,
            handle: x.who === 'me' ? null : x.who,
            fromMe: x.who === 'me',
            type: TAPBACK_TYPES[x.code],
            emoji: x.emoji,
            ...(x.sticker ? { stickerId: x.sticker } : {}),
            part: x.part,
            kind: tapbackVerb(x.code, x.emoji),
          })),
          ...(link && !unsent ? { link } : {}),
          ...(r.audio ? { audio: true } : {}),
          ...(balloonKind(r.balloon) && !unsent ? { app: balloonKind(r.balloon) } : {}),
          ...(r.edited && !unsent ? { edited: true } : {}),
          ...(unsent ? { unsent: true } : {}),
          ...(r.effect ? { effect: String(r.effect).replace(/^com\.apple\.MobileSMS\.expressivesend\./, '').replace(/^com\.apple\.messages\.effect\.CK/, '').replace(/Effect$/, '') } : {}),
          ...(replyCounts.get(r.guid) ? { replyCount: replyCounts.get(r.guid) } : {}),
          ...(original ? {
            replyTo: {
              id: original.id,
              guid: original.guid,
              fromMe: !!original.fromMe,
              senderName: original.fromMe ? 'Me' : nameFor(original.handle) || original.handle || null,
              text: clip(messageText(original), 140),
              ...(origAtt ? { attachment: origAtt } : {}),
            },
          } : {}),
          ...(r.fromMe && r.hasDelivered ? { deliveredAt: new Date(r.deliveredAt).toISOString() } : {}),
          ...(r.fromMe && r.hasRead ? { readAt: new Date(r.readAt).toISOString() } : {}),
          ...(r.downgraded ? { downgraded: true } : {}),
          ...(r.error ? { failed: true } : {}),
        })
      }
      return { chatId, messages, hasMore, ...(anchor ? { hasNewer, around: Number(around) } : {}) }
    })
  }

  // Keep a decoded copy of every message body, refreshed incrementally.
  function refreshIndex(db) {
    const rows = db.prepare(`
      SELECT m.ROWID id, m.text, m.attributedBody, ${APPLE_MS('m.date')} at, m.is_from_me fromMe, h.id handle, cmj.chat_id chatId
      FROM message m
      LEFT JOIN handle h ON h.ROWID = m.handle_id
      LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      WHERE m.ROWID > ? AND (m.associated_message_type = 0 OR m.associated_message_type IS NULL)
    `).all(searchIndex.maxRowid)
    for (const r of rows) {
      const text = messageText(r)
      if (text) searchIndex.rows.set(r.id, { id: r.id, text, lower: text.toLowerCase(), at: r.at, fromMe: !!r.fromMe, handle: r.handle, chatId: r.chatId })
      if (r.id > searchIndex.maxRowid) searchIndex.maxRowid = r.id
    }
  }

  function search(query, { limit = 30, chat = null, since = null, until = null, fromMe = null } = {}) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return []
    return withDb((db) => {
      refreshIndex(db)
      const chatId = chat ? resolveChat(db, chat) : null
      if (chat && !chatId) return []
      const sinceMs = since ? Date.parse(since) : null
      const untilMs = until ? Date.parse(until) : null
      const hits = []
      for (const r of searchIndex.rows.values()) {
        if (chatId && r.chatId !== chatId) continue
        if (sinceMs && r.at < sinceMs) continue
        if (untilMs && r.at > untilMs) continue
        if (fromMe !== null && r.fromMe !== fromMe) continue
        if (words.every((w) => r.lower.includes(w))) hits.push(r)
      }
      hits.sort((a, b) => b.at - a.at)
      const top = hits.slice(0, Math.max(1, Math.min(200, Number(limit) || 30)))
      const chatIds = [...new Set(top.map((h) => h.chatId).filter(Boolean))]
      const titles = new Map()
      if (chatIds.length) {
        const people = participants(db, chatIds)
        for (const c of db.prepare(`SELECT ROWID id, guid, chat_identifier ident, display_name name FROM chat WHERE ROWID IN (${chatIds.map(() => '?').join(',')})`).all(...chatIds)) {
          titles.set(c.id, chatTitle(c, people.get(c.id) || []))
        }
      }
      return top.map((h) => ({
        messageId: h.id,
        chatId: h.chatId,
        chat: titles.get(h.chatId) || null,
        at: new Date(h.at).toISOString(),
        fromMe: h.fromMe,
        sender: h.fromMe ? 'Me' : nameFor(h.handle) || h.handle,
        text: h.text,
      }))
    })
  }

  // The file behind an attachment, for the dashboard to stream. Only paths
  // under ~/Library/Messages are ever returned, after resolving any `..`.
  function fileFor(row) {
    if (!row?.filename) return null
    const library = join(resolvePath(home), 'Library', 'Messages')
    const path = resolvePath(expandHome(row.filename, home))
    if (!path.startsWith(`${library}/`)) return null
    const mime = attachmentMime(row)
    if (existsSync(path)) return { path, mime, name: row.name || null }
    // macOS removes older files to save space once iCloud has them, but keeps the
    // picture Messages itself draws: Caches/Previews mirrors Attachments, as
    // <name>-preview.ktx. A photo is shown from it, a video as its first frame. A GIF's
    // is a sequence of frames that sips cannot read.
    const attachments = `${library}/Attachments/`
    if (/^(image\/(?!gif)|video\/)/.test(mime || '') && path.startsWith(attachments)) {
      const { dir, name } = parsePath(path.slice(attachments.length))
      const preview = join(library, 'Caches', 'Previews', 'Attachments', dir, `${name}-preview.ktx`)
      if (existsSync(preview)) return { path: preview, mime: 'image/ktx', name: `${parsePath(row.name || name).name}.jpg`, preview: true }
    }
    return { path, mime, name: row.name || null, missing: true }
  }

  // How much of an attachment this Mac has: the file, only Messages' own picture of it, or neither.
  function whereFor(row) {
    const local: any = fileFor(row)
    return !local || local.missing ? { missing: true } : local.preview ? { preview: true } : {}
  }

  function attachmentFile(id) {
    return withDb((db) => fileFor(db.prepare('SELECT filename, mime_type mime, transfer_name name FROM attachment WHERE ROWID = ?').get(Number(id))))
  }

  // A group's own photo, if it has one and the file is on this Mac.
  function groupPhotoFile(chatRef) {
    return withDb((db) => {
      const id = resolveChat(db, chatRef)
      if (!id || !columns(db, 'chat').has('properties')) return null
      const guid = groupPhotoGuid(db.prepare('SELECT properties FROM chat WHERE ROWID = ?').get(id)?.properties)
      if (!guid) return null
      return fileFor(db.prepare('SELECT filename, mime_type mime, transfer_name name FROM attachment WHERE guid = ? LIMIT 1').get(guid))
    })
  }

  // What a conversation has shared: its photos and videos (newest first) and its links.
  function sharedIn(chatRef, { limit = 60 } = {}) {
    return withDb((db) => {
      const id = resolveChat(db, chatRef)
      if (!id) return null
      const sticker = columns(db, 'attachment').has('is_sticker') ? 'AND (a.is_sticker = 0 OR a.is_sticker IS NULL)' : ''
      const media = db.prepare(`SELECT a.ROWID id, a.filename, a.mime_type mime, a.transfer_name name, ${col(db, 'attachment', 'a', 'total_bytes', 'bytes')}, m.is_from_me fromMe, ${APPLE_MS('m.date')} at
        FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id
        JOIN message_attachment_join maj ON maj.message_id = m.ROWID JOIN attachment a ON a.ROWID = maj.attachment_id
        WHERE j.chat_id = ? ${sticker} ORDER BY j.message_date DESC LIMIT ?`).all(id, Math.min(300, Number(limit) * 3))
        .filter((r) => !isPluginPayload(r.name || r.filename))
        .map((r) => {
          return { id: r.id, name: r.name || null, mime: attachmentMime(r), bytes: r.bytes || 0, at: new Date(r.at).toISOString(), fromMe: !!r.fromMe, ...whereFor(r) }
        })
        .filter((r) => /^(image|video)\//.test(r.mime || ''))
        .slice(0, limit)
      const links = []
      if (columns(db, 'message').has('balloon_bundle_id')) {
        for (const r of db.prepare(`SELECT m.ROWID id, m.payload_data p, ${APPLE_MS('m.date')} at FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id
          WHERE j.chat_id = ? AND m.balloon_bundle_id = ? AND m.payload_data IS NOT NULL ORDER BY j.message_date DESC LIMIT 40`).all(id, URL_BALLOON)) {
          const card = linkPreview(r.p)
          if (card) links.push({ messageId: r.id, url: card.url, title: card.title, site: card.site, at: new Date(r.at).toISOString() })
        }
      }
      return { media, links }
    })
  }

  // For reactions (react.ts): the message in that chat, whether it is the newest
  // and whether it answers another one. An unsent one takes no reaction.
  function reactTarget(chatRef, messageId) {
    const newest = newestMessage(chatRef)
    return withDb((db) => {
      const id = resolveChat(db, chatRef)
      const n = Number(messageId)
      if (!id || !Number.isSafeInteger(n)) return null
      const cols = columns(db, 'message')
      const row = db.prepare(`SELECT m.ROWID id, m.guid, m.is_from_me fromMe, j.chat_id chatId,
          ${col(db, 'message', 'm', 'thread_originator_guid', 'originator')}
        FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id
        WHERE j.chat_id = ? AND m.ROWID = ? AND (m.associated_message_type = 0 OR m.associated_message_type IS NULL)
          ${cols.has('item_type') ? 'AND (m.item_type = 0 OR m.item_type IS NULL)' : ''}
          ${cols.has('date_retracted') ? 'AND (m.date_retracted = 0 OR m.date_retracted IS NULL)' : ''}`).get(id, n)
      return row ? { id: row.id, guid: row.guid, fromMe: row.fromMe, chatId: row.chatId, reply: !!row.originator, newest: row.id === newest?.id } : null
    })
  }

  // For reactions too: the chat's newest message, my current tapback on
  // a message, and my tapback rows after a watermark.
  function newestMessage(chatRef) {
    return withDb((db) => {
      const id = resolveChat(db, chatRef)
      if (!id) return null
      const itemType = columns(db, 'message').has('item_type') ? 'AND (m.item_type = 0 OR m.item_type IS NULL)' : ''
      return db.prepare(`SELECT m.ROWID id, m.guid, m.is_from_me fromMe, j.chat_id chatId FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id
        WHERE j.chat_id = ? AND (m.associated_message_type = 0 OR m.associated_message_type IS NULL) ${itemType}
        ORDER BY j.message_date DESC, j.message_id DESC LIMIT 1`).get(id) || null
    })
  }

  function myTapback(chatRef, guid) {
    return withDb((db) => {
      const id = resolveChat(db, chatRef)
      const forms = [`bp:${guid}`, ...Array.from({ length: 10 }, (_, p) => `p:${p}/${guid}`)]
      const rows = db.prepare(`SELECT m.associated_message_type amt, m.associated_message_guid assoc FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id
        WHERE j.chat_id = ? AND m.is_from_me = 1 AND m.associated_message_type >= 2000 AND m.associated_message_type < 4000
          AND m.associated_message_guid IN (${forms.map(() => '?').join(',')}) ORDER BY m.date, m.ROWID`).all(id, ...forms)
      // One per part, folded as the badges are: a removal only takes off its own kind.
      const on = new Map<number, number>()
      for (const r of rows) {
        const part = targetPart(r.assoc)
        if (r.amt >= 3000 && on.get(part) !== r.amt - 1000) continue
        on.delete(part)
        if (r.amt < 3000) on.set(part, r.amt)
      }
      const last = [...on].at(-1)
      return last ? { code: last[1], part: last[0] } : null
    })
  }

  // Incoming messages Messages has not marked read, whatever was seen in Totem.
  function unreadIn(chatRef): number[] {
    return withDb((db) => {
      const id = resolveChat(db, chatRef)
      return id ? unreadRows(db, [id]).get(id) || [] : []
    })
  }

  function maxRowid() {
    return withDb((db) => db.prepare('SELECT MAX(ROWID) n FROM message').get().n || 0)
  }

  // My tapback rows after a watermark, in one chat or (chatRef null) any.
  function myTapbacksAfter(chatRef, rowid) {
    return withDb((db) => {
      const id = chatRef === null ? null : resolveChat(db, chatRef)
      return db.prepare(`SELECT m.associated_message_type amt, m.associated_message_guid assoc, j.chat_id chatId FROM message m
        JOIN chat_message_join j ON j.message_id = m.ROWID
        WHERE m.ROWID > ? AND m.is_from_me = 1 AND m.associated_message_type >= 2000 AND m.associated_message_type < 4000
          ${id === null ? '' : 'AND j.chat_id = ?'}`)
        .all(...(id === null ? [rowid] : [rowid, id])).map((r) => ({ amt: r.amt, target: targetGuid(r.assoc), chatId: r.chatId }))
    })
  }

  // The folders under `prefix` (Messages/Attachments/Totem/<dir>/…) that an
  // attachment row still points into.
  function attachmentDirsUnder(prefix) {
    return withDb((db) => {
      const out = new Set()
      for (const r of db.prepare('SELECT filename FROM attachment WHERE filename LIKE ?').all(`%${prefix}%`)) {
        const rest = String(r.filename).split(prefix)[1] || ''
        const dir = rest.split('/')[0]
        if (dir) out.add(dir)
      }
      return out
    })
  }

  // The outgoing message carrying a file we just sent, if Messages has written it.
  function findOutgoingFile({ chatRef, name, afterRowid }) {
    return withDb((db) => {
      const id = resolveChat(db, chatRef)
      const row = db.prepare(`SELECT m.ROWID id, m.error FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID
        JOIN message_attachment_join maj ON maj.message_id = m.ROWID JOIN attachment a ON a.ROWID = maj.attachment_id
        WHERE m.ROWID > ? AND j.chat_id = ? AND m.is_from_me = 1 AND a.transfer_name = ? ORDER BY m.ROWID DESC LIMIT 1`).get(afterRowid, id, name)
      return row ? { id: row.id, error: row.error || 0 } : null
    })
  }

  // Did a message we just handed to Messages.app land in the database? Used to
  // turn "osascript exited 0" into "sent" or "Messages has not recorded it".
  // `chatRef` and `afterRowid` narrow it to a new row in that conversation.
  function findRecentOutgoing({ text, sinceMs, chatRef = null, afterRowid = 0 }: { text: string; sinceMs: number; chatRef?: any; afterRowid?: number }) {
    return withDb((db) => {
      const id = chatRef === null ? null : resolveChat(db, chatRef)
      const rows = db.prepare(`
        SELECT m.ROWID id, m.text, m.attributedBody, m.error, ${APPLE_MS('m.date')} at
        FROM message m WHERE m.is_from_me = 1 AND m.date > ? AND m.ROWID > ?
          AND (? IS NULL OR EXISTS (SELECT 1 FROM chat_message_join j WHERE j.message_id = m.ROWID AND j.chat_id = ?))
        ORDER BY m.date DESC LIMIT 20
      `).all(BigInt(Math.floor(sinceMs - APPLE_EPOCH_MS)) * 1_000_000n, afterRowid, id, id)
      const want = String(text).trim()
      const hit = rows.find((r) => messageText(r) === want)
      return hit ? { id: hit.id, at: new Date(hit.at).toISOString(), error: hit.error || 0 } : null
    })
  }

  function stats() {
    return withDb((db) => {
      const r = db.prepare(`SELECT COUNT(*) n, MIN(${APPLE_MS('date')}) first, MAX(${APPLE_MS('date')}) last FROM message`).get()
      const chats = db.prepare('SELECT COUNT(*) n FROM chat').get().n
      return { messages: r.n, chats, oldest: r.first ? new Date(r.first).toISOString() : null, newest: r.last ? new Date(r.last).toISOString() : null }
    })
  }

  return { listChats, getChat, getMessages, search, attachmentFile, groupPhotoFile, findRecentOutgoing, stats, newestMessage, reactTarget, myTapback, unreadIn, maxRowid, myTapbacksAfter, sharedIn, findOutgoingFile, attachmentDirsUnder }
}
