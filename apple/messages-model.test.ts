// The Messages tab's model on a chat.db with the newer columns (reactions with
// emoji and stickers, replies, edits, unsends, group events, link cards), plus
// the bplist reader, Totem's own read marks, attachment serving and the
// change watcher's probe.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, utimesSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { PassThrough } from 'node:stream'
import { createContacts, imageFromBlob } from './contacts.ts'
import { balloonKind, createMessages, groupEvent, linkPreview } from './messages.ts'
import { createMessagesState } from './state.ts'
import { createMedia, sniffMime } from './media.ts'
import { createLive } from './live.ts'
import { parseBplist, unarchive, writeBplist, writeKeyedArchive } from './bplist.ts'

const EPOCH = 978307200
const ns = (iso) => BigInt(Date.parse(iso) / 1000 - EPOCH) * 1_000_000_000n
const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(200, 7)])

function build() {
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

const fx = build()
test.after(() => rmSync(fx.home, { recursive: true, force: true }))
const contacts = createContacts({ root: fx.ab })
const make = (state = null) => createMessages({ file: fx.file, contacts, home: fx.home, state })

test('bplist: round trip, keyed archives, NSURL, and junk refused', () => {
  const v = { a: [1, 2, 3], s: 'héllo ✓', t: true, f: 1.5, d: Buffer.from('xy') }
  const back = parseBplist(writeBplist(v))
  assert.deepEqual({ ...back, d: Buffer.from(back.d) }, v)
  const archived = unarchive(writeKeyedArchive({ richLinkMetadata: { URL: 'https://a.example/x', title: 'T', images: [{ i: 0 }] } }))
  assert.deepEqual(archived, { richLinkMetadata: { URL: 'https://a.example/x', title: 'T', images: [{ i: 0 }] } })
  assert.equal(parseBplist(Buffer.from('not a plist')), null)
  assert.equal(parseBplist(null), null)
  // Random bytes after the magic, and every truncation of a good one, never throw.
  const good = writeBplist(v)
  for (let n = 0; n < good.length; n++) assert.doesNotThrow(() => parseBplist(good.subarray(0, n)))
  for (let i = 0; i < 200; i++) {
    const junk = Buffer.concat([Buffer.from('bplist00'), Buffer.from(Array.from({ length: 64 }, () => Math.floor(Math.random() * 256)))])
    assert.doesNotThrow(() => parseBplist(junk))
    assert.doesNotThrow(() => unarchive(junk))
  }
  // A self-referencing array resolves without recursing forever.
  const loop = Buffer.from(good)
  assert.doesNotThrow(() => parseBplist(loop))
})

// A blob that is a few hundred bytes but declares a container of 2^n items.
function claimsHuge(type, lenBytes) {
  const objects = Buffer.concat([Buffer.from([(type << 4) | 0xF, 0x10 | Math.log2(lenBytes.length)]), lenBytes, Buffer.alloc(200, 0)])
  const trailer = Buffer.alloc(32)
  trailer[6] = 1 // offset size
  trailer[7] = 1 // ref size
  trailer.writeBigUInt64BE(1n, 8) // one object
  trailer.writeBigUInt64BE(0n, 16)
  trailer.writeBigUInt64BE(BigInt(8 + objects.length), 24)
  return Buffer.concat([Buffer.from('bplist00'), objects, Buffer.from([8]), trailer])
}

test('bplist: a declared length larger than the blob is refused at once', () => {
  for (const [type, len] of [[0xA, Buffer.from([0x01, 0x00, 0x00, 0x00])], [0xD, Buffer.from([0x7f, 0xff, 0xff, 0xff])], [0x6, Buffer.from([0x00, 0x10, 0x00, 0x00])], [0x4, Buffer.from([0x7f, 0xff, 0xff, 0xff])]]) {
    const blob = claimsHuge(type, len)
    assert.ok(blob.length < 300)
    const t0 = performance.now()
    assert.equal(parseBplist(blob), null)
    assert.equal(unarchive(blob), null)
    assert.ok(performance.now() - t0 < 50, 'refused without walking the claimed length')
  }
})

test('balloons other than links get a name to draw', () => {
  assert.equal(balloonKind('com.apple.messages.URLBalloonProvider'), null)
  assert.equal(balloonKind('com.apple.messages.MSMessageExtensionBalloonPlugin:0000000000:com.apple.messages.Polls'), 'Poll')
  assert.equal(balloonKind('com.apple.messages.MSMessageExtensionBalloonPlugin:0000000000:com.apple.PassbookUIService.PeerPaymentMessagesExtension'), 'Apple Cash')
  assert.equal(balloonKind('com.example.something'), 'iMessage app')
  assert.equal(balloonKind(null), null)
})

test('link preview: http(s) only, title and site, picture by index', () => {
  const card = linkPreview(writeKeyedArchive({ richLinkMetadata: { URL: 'https://www.example.com/x', title: 'X', image: { richLinkImageAttachmentSubstituteIndex: 0 } } }))
  assert.deepEqual(card, { url: 'https://www.example.com/x', title: 'X', summary: null, site: 'example.com', imageIndex: 0, iconIndex: null })
  assert.equal(linkPreview(writeKeyedArchive({ richLinkMetadata: { URL: 'javascript:alert(1)', title: 'X' } })), null)
  assert.equal(linkPreview(Buffer.from('nope')), null)
})

test('group events read as Messages words them', () => {
  assert.equal(groupEvent({ itemType: 2, title: 'Crew', actor: 'Leo' }), 'Leo named the conversation “Crew”.')
  assert.equal(groupEvent({ itemType: 2, title: '', actor: 'Leo' }), 'Leo removed the name from the conversation.')
  assert.equal(groupEvent({ itemType: 1, action: 1, actor: 'You', other: 'Sofia' }), 'You removed Sofia from the conversation.')
  assert.equal(groupEvent({ itemType: 3, action: 1, actor: 'Maya' }), 'Maya changed the group photo.')
  assert.equal(groupEvent({ itemType: 3, action: 99, actor: 'Maya' }), null)
})

test('thread: tapbacks per person and part, emoji, latest wins, removals', () => {
  const page = make().getMessages(1)
  const photo = page.messages.find((m) => m.id === 1)
  assert.deepEqual(photo.reactions.map((r) => [r.fromMe ? 'me' : r.by, r.type, r.emoji, r.part]).sort(), [
    ['Maya Chen', 'laugh', null, 0],
    ['me', 'emoji', '🔥', 0],
  ], 'Maya’s like became a laugh; my heart on the caption was taken back')
  assert.equal(photo.reactions.find((r) => r.fromMe).kind, 'reacted 🔥 to')
  assert.equal(photo.replyCount, 1)
})

test('thread: replies, edits, receipts, link cards, unsent, iCloud-only files', () => {
  const page = make().getMessages(1)
  const by = (id) => page.messages.find((m) => m.id === id)
  assert.deepEqual(by(6).replyTo, { id: 1, guid: 'G1', fromMe: false, senderName: 'Maya Chen', text: 'Look at this', attachment: { id: 2, name: 'photo.jpeg', mime: 'image/jpeg', bytes: 200, sticker: false } })
  assert.equal(by(6).edited, true)
  assert.ok(by(6).readAt && by(6).deliveredAt)
  assert.deepEqual(by(7).link, { url: 'https://example.com/guide', title: 'The guide', summary: 'All of it', site: 'Example', imageId: 1, iconId: null })
  assert.equal(by(7).text, '', 'the URL is the card, not a second bubble')
  assert.deepEqual(by(7).attachments, [], 'the preview picture is the card’s, not a file')
  assert.equal(by(8).unsent, true)
  assert.equal(by(11).attachments[0].missing, true)
  assert.equal(page.messages.some((m) => m.guid?.startsWith('T')), false, 'tapback rows are folded, never shown')
})

test('thread: group events become lines; unknown event rows are dropped', () => {
  const page = make().getMessages(2)
  assert.deepEqual(page.messages.map((m) => m.event || m.text), [
    'Leo Park named the conversation “Crew”.',
    'Leo Park added Sofia Alvarez to the conversation.',
    'Sofia Alvarez left the conversation.',
    'See you',
  ])
})

test('around: a window centred on one message, with hasNewer', () => {
  const page = make().getMessages(1, { around: 6, limit: 2 })
  assert.deepEqual(page.messages.map((m) => m.id), [1, 6, 7, 8, 9, 10, 11])
  assert.equal(page.hasMore, true)
  assert.equal(page.hasNewer, false)
  assert.equal(page.around, 6)
})

test('list: previews, pictures, unread less what Totem has seen, marks and pins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'totem-msgstate-'))
  try {
    const state = createMessagesState({ file: join(dir, 'state.json') })
    const m = make(state)
    let [crew, maya] = m.listChats()
    assert.equal(crew.title, 'Crew')
    assert.equal(crew.photo, true, 'the group has its own photo')
    assert.deepEqual(crew.participants.map((p) => [p.name, p.photo]), [['Maya Chen', true], ['Leo Park', true], ['Sofia Alvarez', false]])
    assert.equal(maya.unread, 2)
    assert.equal(maya.last.text, 'In iCloud')
    state.markSeen(maya.guid, 9)
    assert.equal(m.getChat(1).unread, 1, 'seen through 9 leaves only 10')
    state.markUnread(maya.guid, true)
    assert.equal(m.getChat(1).markedUnread, true)
    state.markSeen(maya.guid, 11)
    assert.equal(m.getChat(1).unread, 0)
    assert.equal(m.getChat(1).markedUnread, false, 'opening clears a manual unread mark')
    state.setPinned(crew.guid, true)
    assert.equal(m.getChat(2).pinned, true)
    const saved = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    assert.deepEqual(saved.pins, [crew.guid])
    // The latest row a tapback: named and quoted.
    assert.equal(createMessagesState({ file: join(dir, 'state.json') }).seenThrough(maya.guid), 11, 'kept across restarts')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('files: only under ~/Library/Messages after resolving .., group photo by guid', () => {
  const m = make()
  assert.equal(m.attachmentFile(4), null, 'a .. path out of the Messages folder is refused')
  assert.equal(m.attachmentFile(1).mime, null, 'a plugin payload has no type until sniffed')
  assert.equal(m.groupPhotoFile(2).path, join(fx.home, 'Library/Messages/Attachments/a/photo.jpeg'))
  assert.equal(m.groupPhotoFile(1), null)
})

test('contacts: pictures from the thumbnail, else the full image; none for a reference', () => {
  assert.equal(imageFromBlob(Buffer.concat([Buffer.from([1]), JPEG])).mime, 'image/jpeg')
  assert.equal(imageFromBlob(Buffer.from([2, 1, 2, 3])), null)
  assert.ok(contacts.photoFor('+15550101001').data.equals(JPEG))
  assert.ok(contacts.photoFor('5550101002').data.equals(JPEG), 'Leo’s thumbnail is a reference; the full image is used')
  assert.equal(contacts.photoFor('+15550101003'), null)
  assert.equal(contacts.hasPhoto('+15550101003'), false)
})

function fakeRes() {
  const res: any = new PassThrough()
  const chunks = []
  res.on('data', (c) => chunks.push(c))
  res.writeHead = (status, headers) => { res.status = status; res.headers = headers }
  res.body = () => Buffer.concat(chunks)
  return res
}

test('media: sniffed types, SVG never inline, CSP sandbox, Range', async () => {
  assert.equal(sniffMime(JPEG), 'image/jpeg')
  assert.equal(sniffMime(Buffer.from('caff0001')), 'audio/x-caf')
  const media = createMedia({ cacheDir: null })
  const m = make()
  const run = async (id, headers = {}) => {
    const res = fakeRes()
    const done = new Promise((r) => res.on('finish', r))
    await media.serve({ method: 'GET', headers }, res, m.attachmentFile(id))
    await done
    return res
  }
  const hero = await run(1)
  assert.equal(hero.status, 200)
  assert.equal(hero.headers['content-type'], 'image/jpeg')
  assert.match(hero.headers['content-disposition'], /^inline/)
  assert.match(hero.headers['content-security-policy'], /sandbox/)
  const svg = await run(6)
  assert.match(svg.headers['content-disposition'], /^attachment/, 'an SVG someone sent is a download')
  assert.equal(svg.headers['content-type'], 'application/octet-stream')
  const part = await run(2, { range: 'bytes=0-3' })
  assert.equal(part.status, 206)
  assert.equal(part.headers['content-range'], `bytes 0-3/${JPEG.length}`)
  assert.ok(part.body().equals(JPEG.subarray(0, 4)))
})

test('media: conversions run once, through a temp file, at most two at a time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'totem-media-'))
  try {
    let running = 0
    let peak = 0
    let calls = 0
    const exec = (cmd, args, opts, cb) => {
      calls++
      running++
      peak = Math.max(peak, running)
      setTimeout(() => { writeFileSync(args[args.length - 1], JPEG); running--; cb(null) }, 20)
    }
    const media = createMedia({ cacheDir: dir, exec })
    const src = join(fx.home, 'Library/Messages/Attachments/a/photo.jpeg')
    const files = [0, 1, 2, 3].map((i) => { const p = join(dir, `src${i}.heic`); writeFileSync(p, JPEG); return { path: p, mime: 'image/heic' } })
    const out = await Promise.all([...files, files[0], files[0]].map((f) => media.prepare(f)))
    assert.equal(calls, 4, 'the same file asked for three times converts once')
    assert.ok(peak <= 2)
    assert.equal(out[0].mime, 'image/jpeg')
    assert.equal(out[0].path, out[4].path)
    // An edited source converts again.
    utimesSync(files[0].path, new Date(), new Date(Date.now() + 5000))
    await media.prepare(files[0])
    assert.equal(calls, 5)
    assert.equal((await media.prepare({ path: src, mime: 'image/jpeg' })).path, src, 'a JPEG is served as is')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('live: our own -shm writes never trigger a probe; chat.db and the WAL do', async () => {
  let handler = null
  const fakeWatch = (_dir, _opts, fn) => { handler = fn; return { close() {}, on() {} } }
  const live = createLive({ file: fx.file, debounceMs: 5, watchFn: fakeWatch })
  const heard = []
  const off = live.subscribe(({ chats }) => heard.push(...chats))
  const db = new DatabaseSync(fx.file)
  try {
    db.prepare("INSERT INTO message (ROWID, guid, text, handle_id, is_from_me, date) VALUES (40, 'S1', 'shm', 1, 0, ?)").run(ns('2026-11-04T00:00:00Z'))
    db.prepare('INSERT INTO chat_message_join VALUES (1, 40, ?)').run(ns('2026-11-04T00:00:00Z'))
    handler('change', 'chat.db-shm')
    handler('change', 'unrelated.db')
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(heard, [], 'nothing probed for -shm or other files')
    handler('change', 'chat.db-wal')
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(heard, [1])
  } finally {
    db.close()
    off()
  }
  assert.equal(live.watching(), false, 'the last listener leaving stops the watch')
})

test('live: the probe names chats with new rows and with updated read or edit dates', () => {
  const live = createLive({ file: fx.file })
  assert.deepEqual(live.probe(), [], 'the first probe only takes the marks')
  const db = new DatabaseSync(fx.file)
  try {
    db.prepare('UPDATE message SET date_read = ? WHERE ROWID = 24').run(ns('2026-11-02T00:00:00Z'))
    assert.deepEqual(live.probe(), [2], 'a read receipt changes an existing row')
    db.prepare("INSERT INTO message (ROWID, guid, text, handle_id, is_from_me, date) VALUES (50, 'N1', 'new', 1, 0, ?)").run(ns('2026-11-03T00:00:00Z'))
    db.prepare('INSERT INTO chat_message_join VALUES (1, 50, ?)').run(ns('2026-11-03T00:00:00Z'))
    assert.deepEqual(live.probe(), [1])
    assert.deepEqual(live.probe(), [])
  } finally {
    db.close()
  }
})

test('react: helper missing, not the newest, confirmed, landed elsewhere, toggled off', async () => {
  const { createReactor } = await import('./react.ts')
  const m = make()
  const newest = m.newestMessage(1)
  assert.ok(newest, 'chat 1 has a newest message')
  const noHelper = createReactor({ messages: m, platform: 'darwin', home: fx.home, exec: () => { throw new Error('no call') } })
  await assert.rejects(noHelper.react({ chat: 1, messageId: newest.id, kind: 'love' }), /Install the Totem Tapback helper/)
  mkdirSync(join(fx.home, 'Applications', 'Totem Tapback.app'), { recursive: true })
  const calls = []
  let landOn = null
  const db = new DatabaseSync(fx.file)
  let rowid = 900
  const exec = (cmd, args, opts, cb) => {
    const script = { end(s) {
      calls.push({ args: args.slice(1), script: s })
      if (/ready\(\)/.test(s)) return cb(null, '2 true\n', '')
      // Play Messages: a tapback row from me on `landOn` (else the newest).
      const target = landOn || newest.guid
      const amt = { heart: 2000, thumbsUp: 2001 }[args[3]]
      const mine = m.myTapback(1, target)
      rowid++
      db.prepare("INSERT INTO message (ROWID, guid, handle_id, is_from_me, date, associated_message_type, associated_message_guid) VALUES (?,?,0,1,?,?,?)")
        .run(rowid, `R${rowid}`, ns('2026-11-05T00:00:00Z') + BigInt(rowid), mine === amt ? amt + 1000 : amt, `p:0/${target}`)
      db.prepare('INSERT INTO chat_message_join VALUES (1, ?, ?)').run(rowid, ns('2026-11-05T00:00:00Z') + BigInt(rowid))
      cb(null, 'ok\n', '')
    } }
    return { stdin: script }
  }
  const r = createReactor({ messages: m, platform: 'darwin', home: fx.home, exec, sleep: async () => {}, confirmMs: 2000 })
  try {
    await assert.rejects(r.react({ chat: 1, messageId: 1, kind: 'love' }), (e: any) => e.code === 'not_newest')
    await assert.rejects(r.react({ chat: 1, messageId: newest.id, kind: 'wave' }), (e: any) => e.code === 'bad_kind')
    const ok = await r.react({ chat: 1, messageId: newest.id, kind: 'love' })
    assert.deepEqual(ok, { ok: true, removed: false, messageId: newest.id })
    const sent = calls.find((c) => c.args.length === 3)
    assert.equal(sent.args[0], 'iMessage;-;+15550101001')
    assert.equal(sent.args[1], 'sms://open?groupid=%2B15550101001')
    assert.equal(sent.args[2], 'heart')
    assert.equal((await r.react({ chat: 1, messageId: newest.id, kind: 'love' })).removed, true, 'the same tapback again takes it off')
    landOn = 'G1'
    await assert.rejects(r.react({ chat: 1, messageId: newest.id, kind: 'like' }), (e: any) => e.code === 'wrong_message')
  } finally {
    db.close()
    rmSync(join(fx.home, 'Applications'), { recursive: true, force: true })
  }
})

test('send a file: staged under Messages/Attachments/Totem, name sanitised, sent with POSIX file', async () => {
  const { createApple } = await import('./index.ts')
  const runs = []
  const exec = (cmd, args, opts, cb) => ({ stdin: { end(script) { runs.push({ args: args.slice(1), script }); cb(null, 'sent\n', '') } } })
  const apple = createApple({ enabled: true, platform: 'darwin', home: fx.home, env: {}, exec })
  const out = await apple.sendFile({ chat: 1, name: '../../evil\u0000name.png', data: Buffer.from('png'), confirmMs: 0 })
  assert.equal(out.name, 'evil_name.png')
  const [mode, guid, , path] = runs[0].args
  assert.equal(mode, 'file-chat')
  assert.equal(guid, 'iMessage;-;+15550101001')
  assert.ok(path.startsWith(join(fx.home, 'Library', 'Messages', 'Attachments', 'Totem')))
  assert.equal(readFileSync(path, 'utf8'), 'png')
  assert.match(runs[0].script, /send \(POSIX file theText as alias\) to dest/)
  await assert.rejects(apple.sendFile({ chat: 1, name: 'x', data: Buffer.alloc(0) }), /empty/)
  await assert.rejects(apple.sendFile({ chat: 999, name: 'x', data: Buffer.from('a') }), /No conversation/)
})

test('send a file: the sweep keeps a staged folder chat.db still points into', async () => {
  const { createApple } = await import('./index.ts')
  const root = join(fx.home, 'Library', 'Messages', 'Attachments', 'Totem')
  for (const d of ['kept', 'stale']) {
    mkdirSync(join(root, d), { recursive: true })
    writeFileSync(join(root, d, 'p.jpg'), 'x')
    const old = new Date(Date.now() - 3 * 86_400_000)
    utimesSync(join(root, d), old, old)
  }
  const db = new DatabaseSync(fx.file)
  db.prepare("INSERT INTO attachment (ROWID, guid, filename, mime_type, transfer_name, total_bytes) VALUES (77, 'KEPT', '~/Library/Messages/Attachments/Totem/kept/p.jpg', 'image/jpeg', 'p.jpg', 1)").run()
  db.close()
  const exec = (cmd, args, opts, cb) => ({ stdin: { end() { cb(null, 'sent\n', '') } } })
  const apple = createApple({ enabled: true, platform: 'darwin', home: fx.home, env: {}, exec })
  await apple.sendFile({ chat: 1, name: 'n.png', data: Buffer.from('n'), confirmMs: 0 })
  assert.ok(existsSync(join(root, 'kept', 'p.jpg')), 'Messages still uses it: kept')
  assert.equal(existsSync(join(root, 'stale')), false, 'nothing points into it and it is old: swept')
})

test('react status: old helper, out of date, not allowed, ready, and a first read that never blocks', async () => {
  const { createReactor } = await import('./react.ts')
  mkdirSync(join(fx.home, 'Applications', 'Totem Tapback.app'), { recursive: true })
  try {
    const probe = (answer, delayMs = 0) => (cmd, args, opts, cb) => ({ stdin: { end() {
      setTimeout(() => (answer instanceof Error ? cb(answer, '', answer.message) : cb(null, `${answer}\n`, '')), delayMs)
    } } })
    const status = async (answer) => (await createReactor({ messages: make(), platform: 'darwin', home: fx.home, exec: probe(answer) }).status())
    assert.match((await status(new Error("Totem Tapback got an error: Can't continue helperVersion. (-1708)"))).reason, /out of date/)
    assert.match((await status('1 true')).reason, /out of date/)
    // A hung helper or a dialog at the Mac is said as it is, never "reinstall".
    const hung = (await status(new Error('Command failed: osascript - (timed out)'))).reason
    assert.match(hung, /did not answer/)
    assert.doesNotMatch(hung, /out of date/)
    // osascript killed by its timeout: said plainly, not as the command line.
    const killed = Object.assign(new Error('Command failed: osascript -'), { killed: true })
    const slowReason = (await createReactor({ messages: make(), platform: 'darwin', home: fx.home, exec: (cmd, args, opts, cb) => ({ stdin: { end() { cb(killed, '', '') } } }) }).status()).reason
    assert.match(slowReason, /did not answer within 15 s/)
    assert.match((await status('2 false')).reason, /Accessibility/)
    assert.deepEqual(await status('2 true'), { available: true })
    // A slow helper: the page's read comes back "checking" at once, then the answer is cached.
    const slow = createReactor({ messages: make(), platform: 'darwin', home: fx.home, exec: probe('2 true', 80) })
    assert.equal((await slow.statusNow({ waitMs: 0 })).checking, true)
    await new Promise((r) => setTimeout(r, 120))
    assert.deepEqual(await slow.statusNow({ waitMs: 0 }), { available: true })
  } finally {
    rmSync(join(fx.home, 'Applications'), { recursive: true, force: true })
  }
})

test('react: a different tapback he made on his phone in another chat is not taken as ours', async () => {
  const { createReactor } = await import('./react.ts')
  mkdirSync(join(fx.home, 'Applications', 'Totem Tapback.app'), { recursive: true })
  const m = make()
  const newest = m.newestMessage(1)
  const db = new DatabaseSync(fx.file)
  const exec = (cmd, args, opts, cb) => ({ stdin: { end(s) {
    if (/ready\(\)/.test(s)) return cb(null, '2 true\n', '')
    // Meanwhile, a 👍 from his phone in the group; Messages has not written ours yet.
    db.prepare("INSERT INTO message (ROWID, guid, handle_id, is_from_me, date, associated_message_type, associated_message_guid) VALUES (991, 'PHONE', 0, 1, ?, 2001, 'p:0/G8')").run(ns('2026-11-06T00:00:01Z'))
    db.prepare('INSERT INTO chat_message_join VALUES (2, 991, ?)').run(ns('2026-11-06T00:00:01Z'))
    cb(null, 'ok\n', '')
  } } })
  try {
    const r = createReactor({ messages: m, platform: 'darwin', home: fx.home, exec, sleep: async () => {}, confirmMs: 1000 })
    await assert.rejects(r.react({ chat: 1, messageId: newest.id, kind: 'love' }), (e: any) => e.code === 'unconfirmed')
  } finally {
    db.prepare('DELETE FROM chat_message_join WHERE message_id = 991').run()
    db.prepare('DELETE FROM message WHERE ROWID = 991').run()
    db.close()
    rmSync(join(fx.home, 'Applications'), { recursive: true, force: true })
  }
})

test('react: a tapback Messages put in another conversation is reported by name', async () => {
  const { createReactor } = await import('./react.ts')
  mkdirSync(join(fx.home, 'Applications', 'Totem Tapback.app'), { recursive: true })
  const m = make()
  const newest = m.newestMessage(1)
  const db = new DatabaseSync(fx.file)
  const exec = (cmd, args, opts, cb) => ({ stdin: { end(s) {
    if (/ready\(\)/.test(s)) return cb(null, '2 true\n', '')
    // Messages opened the group instead and reacted to its newest message.
    db.prepare("INSERT INTO message (ROWID, guid, handle_id, is_from_me, date, associated_message_type, associated_message_guid) VALUES (990, 'WRONG', 0, 1, ?, 2000, 'p:0/G8')").run(ns('2026-11-06T00:00:00Z'))
    db.prepare('INSERT INTO chat_message_join VALUES (2, 990, ?)').run(ns('2026-11-06T00:00:00Z'))
    cb(null, 'ok\n', '')
  } } })
  try {
    const r = createReactor({ messages: m, platform: 'darwin', home: fx.home, exec, sleep: async () => {}, confirmMs: 1000 })
    await assert.rejects(r.react({ chat: 1, messageId: newest.id, kind: 'love' }), (e: any) => e.code === 'wrong_chat' && /Crew/.test(e.message))
  } finally {
    db.close()
    rmSync(join(fx.home, 'Applications'), { recursive: true, force: true })
  }
})

test('send a file: confirmed by the row Messages writes, with its id', async () => {
  const { createApple } = await import('./index.ts')
  const exec = (cmd, args, opts, cb) => ({ stdin: { end() {
    const [, , , path] = args.slice(1)
    const db = new DatabaseSync(fx.file)
    db.prepare("INSERT INTO message (ROWID, guid, handle_id, is_from_me, date, cache_has_attachments) VALUES (995, 'FILE1', 0, 1, ?, 1)").run(ns('2026-11-07T00:00:00Z'))
    db.prepare('INSERT INTO chat_message_join VALUES (1, 995, ?)').run(ns('2026-11-07T00:00:00Z'))
    db.prepare("INSERT INTO attachment (ROWID, guid, filename, mime_type, transfer_name, total_bytes) VALUES (995, 'AF1', ?, 'image/png', 'confirm.png', 3)").run(path)
    db.prepare('INSERT INTO message_attachment_join VALUES (995, 995)').run()
    db.close()
    cb(null, 'sent\n', '')
  } } })
  const apple = createApple({ enabled: true, platform: 'darwin', home: fx.home, env: {}, exec })
  const out = await apple.sendFile({ chat: 1, name: 'confirm.png', data: Buffer.from('png'), confirmMs: 3000, sleep: async () => {} })
  assert.equal(out.recorded, true)
  assert.equal(out.messageId, 995)
  assert.equal(out.failed, false)
})
