// A Mac home folder with a small chat.db and Contacts, for the Messages tests.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { writeBplist, writeKeyedArchive } from '../bplist.ts'

export const EPOCH = 978307200
export const ns = (iso) => BigInt(Date.parse(iso) / 1000 - EPOCH) * 1_000_000_000n
export const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(200, 7)])

export function build() {
  const home = mkdtempSync(join(tmpdir(), 'totem-msgmodel-'))
  const ab = join(home, 'Library', 'Application Support', 'AddressBook')
  mkdirSync(ab, { recursive: true })
  const c = new DatabaseSync(join(ab, 'AddressBook-v22.abcddb'))
  c.exec(`
    CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZORGANIZATION TEXT, ZNICKNAME TEXT, ZTHUMBNAILIMAGEDATA BLOB, ZIMAGEDATA BLOB);
    CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT, ZLABEL TEXT);
    CREATE TABLE ZABCDEMAILADDRESS (ZOWNER INTEGER, ZADDRESS TEXT, ZLABEL TEXT);
    INSERT INTO ZABCDPHONENUMBER VALUES (1, '+1 555 010 1001', NULL), (2, '+1 555 010 1002', NULL), (3, '+1 555 010 1003', NULL);
  `)
  const rec = c.prepare('INSERT INTO ZABCDRECORD (Z_PK, ZFIRSTNAME, ZLASTNAME, ZTHUMBNAILIMAGEDATA, ZIMAGEDATA) VALUES (?,?,?,?,?)')
  rec.run(1, 'Maya', 'Chen', Buffer.concat([Buffer.from([1]), JPEG]), null)
  rec.run(2, 'Leo', 'Park', Buffer.from([2, ...Buffer.alloc(37, 1)]), JPEG) // a reference; the full image is in ZIMAGEDATA
  rec.run(3, 'Sofia', 'Alvarez', null, null)
  c.close()

  const dir = join(home, 'Library', 'Messages')
  mkdirSync(join(dir, 'Attachments', 'a'), { recursive: true })
  writeFileSync(join(dir, 'Attachments', 'a', 'hero.pluginPayloadAttachment'), JPEG)
  writeFileSync(join(dir, 'Attachments', 'a', 'photo.jpeg'), JPEG)
  writeFileSync(join(dir, 'Attachments', 'a', 'evil.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  const db = new DatabaseSync(join(dir, 'chat.db'))
  db.exec(`
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, service TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, chat_identifier TEXT, display_name TEXT, service_name TEXT, properties BLOB);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, text TEXT, attributedBody BLOB, handle_id INTEGER, is_from_me INTEGER,
      date INTEGER, date_read INTEGER DEFAULT 0, date_delivered INTEGER DEFAULT 0, is_read INTEGER DEFAULT 1, service TEXT,
      cache_has_attachments INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0, associated_message_guid TEXT,
      associated_message_emoji TEXT, thread_originator_guid TEXT, date_edited INTEGER DEFAULT 0, date_retracted INTEGER DEFAULT 0,
      message_summary_info BLOB, item_type INTEGER DEFAULT 0, group_action_type INTEGER DEFAULT 0, group_title TEXT, other_handle INTEGER DEFAULT 0,
      balloon_bundle_id TEXT, payload_data BLOB, is_audio_message INTEGER DEFAULT 0, expressive_send_style_id TEXT, was_downgraded INTEGER DEFAULT 0,
      error INTEGER DEFAULT 0);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
    CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, guid TEXT, filename TEXT, mime_type TEXT, transfer_name TEXT, total_bytes INTEGER, is_sticker INTEGER DEFAULT 0, hide_attachment INTEGER DEFAULT 0);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    INSERT INTO handle VALUES (1, '+15550101001', 'iMessage'), (2, '+15550101002', 'iMessage'), (3, '+15550101003', 'iMessage');
    INSERT INTO chat_handle_join VALUES (1, 1), (2, 1), (2, 2), (2, 3);
    INSERT INTO attachment VALUES
      (1, 'AT1', '~/Library/Messages/Attachments/a/hero.pluginPayloadAttachment', NULL, 'hero.pluginPayloadAttachment', 200, 0, 0),
      (2, 'AT2', '~/Library/Messages/Attachments/a/photo.jpeg', 'image/jpeg', 'photo.jpeg', 200, 0, 0),
      (3, 'AT3', '~/Library/Messages/Attachments/a/gone.heic', 'image/heic', 'gone.heic', 900, 0, 0),
      (4, 'AT4', '~/Library/Messages/../../../etc/passwd', 'text/plain', 'passwd', 10, 0, 0),
      (5, 'GROUPPIC', '~/Library/Messages/Attachments/a/photo.jpeg', 'image/jpeg', 'photo.jpeg', 200, 0, 0),
      (6, 'AT6', '~/Library/Messages/Attachments/a/evil.svg', 'image/svg+xml', 'evil.svg', 80, 0, 0);
  `)
  db.prepare('INSERT INTO chat VALUES (?,?,?,?,?,?)').run(1, 'iMessage;-;+15550101001', '+15550101001', '', 'iMessage', null)
  db.prepare('INSERT INTO chat VALUES (?,?,?,?,?,?)').run(2, 'iMessage;+;chat9', 'chat9', 'Crew', 'iMessage', writeBplist({ groupPhotoGuid: 'GROUPPIC', other: 1 }))
  const url = 'https://example.com/guide'
  const payload = writeKeyedArchive({ richLinkMetadata: { URL: url, originalURL: url, title: 'The guide', summary: 'All of it', siteName: 'Example', image: { richLinkImageAttachmentSubstituteIndex: 0 } } })
  const ins = db.prepare(`INSERT INTO message (ROWID, guid, text, handle_id, is_from_me, date, is_read, service, cache_has_attachments, associated_message_type,
    associated_message_guid, associated_message_emoji, thread_originator_guid, date_edited, date_retracted, item_type, group_action_type, group_title,
    other_handle, balloon_bundle_id, payload_data, date_delivered, date_read, message_summary_info) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  const join_ = db.prepare('INSERT INTO chat_message_join VALUES (?,?,?)')
  let t = Date.parse('2026-11-01T12:00:00Z')
  const row = (chat, o) => {
    t += 60_000
    const at = ns(new Date(t).toISOString())
    ins.run(o.id, o.guid, o.text ?? null, o.from || 0, o.from ? 0 : 1, at, o.unread ? 0 : 1, 'iMessage', o.att ? 1 : 0, o.amt || 0, o.assoc || null,
      o.emoji || null, o.reply || null, o.edited ? at + 1n : 0, o.retracted ? at + 1n : 0, o.itemType || 0, o.action || 0, o.title || null,
      o.other || 0, o.link ? 'com.apple.messages.URLBalloonProvider' : null, o.link ? payload : null, o.from ? 0 : at + 1n, o.read ? at + 2n : 0,
      o.summary || null)
    join_.run(chat, o.id, at)
  }
  row(1, { id: 1, guid: 'G1', text: 'Look at this', from: 1, att: true })
  db.prepare('INSERT INTO message_attachment_join VALUES (1, 2)').run()
  row(1, { id: 2, guid: 'T1', from: 0, amt: 2006, assoc: 'p:0/G1', emoji: '🔥' })
  row(1, { id: 3, guid: 'T2', from: 0, amt: 2000, assoc: 'p:1/G1' }) // a heart on the caption, from me
  row(1, { id: 4, guid: 'T3', from: 1, amt: 2001, assoc: 'p:0/G1' }) // Maya likes her own photo
  row(1, { id: 5, guid: 'T4', from: 1, amt: 2003, assoc: 'p:0/G1' }) // …then changes it to a laugh, with no removal row
  row(1, { id: 6, guid: 'G2', text: 'Adding it to the list', reply: 'G1', edited: true, read: true })
  row(1, { id: 7, guid: 'G3', text: url, from: 1, link: true, att: true })
  db.prepare('INSERT INTO message_attachment_join VALUES (7, 1)').run()
  row(1, { id: 8, guid: 'G4', text: null, from: 1, retracted: true })
  row(1, { id: 9, guid: 'G5', text: 'Unread one', from: 1, unread: true })
  row(1, { id: 10, guid: 'G6', text: 'Unread two', from: 1, unread: true })
  row(1, { id: 11, guid: 'G7', text: 'In iCloud', from: 1, att: true })
  db.prepare('INSERT INTO message_attachment_join VALUES (11, 3)').run()
  row(1, { id: 12, guid: 'T5', from: 0, amt: 3000, assoc: 'p:1/G1' }) // I take my heart back
  row(2, { id: 20, guid: 'E1', from: 2, itemType: 2, title: 'Crew' })
  row(2, { id: 21, guid: 'E2', from: 2, itemType: 1, action: 0, other: 3 })
  row(2, { id: 22, guid: 'E3', from: 3, itemType: 3, action: 0 })
  row(2, { id: 23, guid: 'E4', from: 2, itemType: 6 }) // a FaceTime row: no line in the thread
  row(2, { id: 24, guid: 'G8', text: 'See you', from: 2 })
  db.close()
  return { home, file: join(dir, 'chat.db'), ab }
}
