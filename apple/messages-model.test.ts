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
import { createContacts, exactKey, handleKey, imageFromBlob } from './contacts.ts'
import { createSharedPhotos } from './shared-photos.ts'
import { balloonKind, createMessages, groupEvent, linkPreview } from './messages.ts'
import { createMessagesState } from './state.ts'
import { createMedia, sniffMime } from './media.ts'
import { createLive } from './live.ts'
import { parseBplist, PlistUid, unarchive, writeBplist, writeKeyedArchive } from './bplist.ts'
import { build, JPEG, ns } from './testing/messages-home.ts'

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
    const t0 = process.cpuUsage()
    assert.equal(parseBplist(blob), null)
    assert.equal(unarchive(blob), null)
    assert.ok(process.cpuUsage(t0).user < 500_000, 'refused without walking the claimed length')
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

test('contacts: a picture kept in its own file, and photos people share, the card’s first and a stranger’s only once answered', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'totem-pics-'))
  try {
    const card = '1B2C3D4E-0000-4000-8000-0123456789AB'
    const ab = join(dir, 'AddressBook')
    mkdirSync(join(ab, '.AddressBook-v22_SUPPORT', '_EXTERNAL_DATA'), { recursive: true })
    writeFileSync(join(dir, 'secret'), 'x')
    writeFileSync(join(ab, '.AddressBook-v22_SUPPORT', '_EXTERNAL_DATA', card), JPEG)
    const db = new DatabaseSync(join(ab, 'AddressBook-v22.abcddb'))
    db.exec(`
      CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZORGANIZATION TEXT, ZNICKNAME TEXT, ZTHUMBNAILIMAGEDATA BLOB, ZIMAGEDATA BLOB);
      CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT, ZLABEL TEXT);
      CREATE TABLE ZABCDEMAILADDRESS (ZOWNER INTEGER, ZADDRESS TEXT, ZLABEL TEXT);
      INSERT INTO ZABCDPHONENUMBER VALUES (1, '+1 555 010 2001', NULL), (2, '+1 555 010 2002', NULL), (3, '+1 555 010 2003', NULL), (4, '555-010-2004', NULL);
      INSERT INTO ZABCDEMAILADDRESS VALUES (2, 'leo@example.com', NULL);
    `)
    const rec = db.prepare('INSERT INTO ZABCDRECORD (Z_PK, ZFIRSTNAME, ZTHUMBNAILIMAGEDATA) VALUES (?,?,?)')
    const ref = (name) => Buffer.concat([Buffer.from([2]), Buffer.from(name), Buffer.from([0])])
    rec.run(1, 'Maya', ref(card))
    rec.run(2, 'Leo', null)
    rec.run(3, 'Sofia', ref('../../../secret'))
    rec.run(4, 'Noor', ref('1B2C3D4E-0000-4000-8000-000000000000'))
    db.close()

    const nick = join(dir, 'NickNameCache')
    mkdirSync(nick)
    const share = (file, rows) => {
      const store = new DatabaseSync(join(nick, file))
      store.exec('CREATE TABLE kvtable (ROWID INTEGER PRIMARY KEY, key TEXT, value BLOB)')
      const put = store.prepare('INSERT INTO kvtable (key, value) VALUES (?, ?)')
      // Records nobody should trust, ahead of the good ones.
      put.run('version', 42)
      put.run('+15550109009', writeBplist({ $objects: ['$null', { 'NS.objects': 1 }], $top: { root: new PlistUid(1) } }))
      for (const [who, path] of [['+15550109010', '/x/..'], ['+15550109011', '/'], ['+15550109012', `/x/${file}`], ['Apple', '/x/maya-ad']]) put.run(who, writeKeyedArchive({ ai: { imageFilePath: path } }))
      for (const [who, name, sensitive = false] of rows) {
        writeFileSync(join(nick, name), JPEG)
        put.run(who, writeKeyedArchive({ ai: { imageFilePath: `/elsewhere/${name}`, contentIsSensitive: sensitive } }))
      }
      store.close()
    }
    share('pendingNicknamesKeyStore.db', [['leo@example.com', 'leo-ad'], ['+15550102004', 'noor-ad'], ['+445550102003', 'other-ad'], ['+15550109001', 'stranger-ad']])
    share('handledNicknamesKeyStore.db', [['+15550102001', 'maya-ad'], ['+15550109002', 'answered-ad'], ['+15550109003', 'hidden-ad', true]])

    const c = createContacts({ root: ab, shared: createSharedPhotos({ dir: nick, keyOf: exactKey }) })
    assert.equal(c.photoFor('+15550102001').path, join(ab, '.AddressBook-v22_SUPPORT', '_EXTERNAL_DATA', card), 'the card’s own picture wins')
    assert.equal(c.photoFor('+15550102002').path, join(nick, 'leo-ad'), 'shared from an address, shown for the number')
    assert.equal(c.search('leo')[0].photo, true)
    assert.equal(c.photoFor('+15550102003'), null, 'neither a reference that is not a file name, nor a photo from another country’s number with the same last ten digits')
    assert.equal(c.hasPhoto('+15550102003'), false)
    assert.equal(c.photoFor('+15550102004').path, join(nick, 'noor-ad'), 'a card reference to a file that is gone, a number saved without its country')
    assert.equal(c.hasPhoto('+15550109001'), false, 'a stranger not answered yet')
    assert.equal(c.photoFor('+15550109002').path, join(nick, 'answered-ad'))
    assert.equal(c.hasPhoto('+15550109003'), false, 'one Apple marked sensitive')
    for (const who of ['+15550109009', '+15550109010', '+15550109011', '+15550109012', 'Apple', 'CHASE', '']) assert.equal(c.photoFor(who), null, who)
    rmSync(join(ab, '.AddressBook-v22_SUPPORT', '_EXTERNAL_DATA', card))
    assert.equal(c.photoFor('+15550102001').path, join(nick, 'maya-ad'), 'the card’s file has since gone')

    // Drawn small, as a PNG so a clear background stays clear.
    const calls = []
    const media = createMedia({ cacheDir: join(dir, 'cache'), exec: (cmd, args, _o, cb) => { calls.push(args); writeFileSync(args.at(-1), 'png'); cb(null) } })
    const big = join(nick, 'big-ad')
    writeFileSync(big, Buffer.from('89504e470d0a1a0a0000', 'hex'))
    assert.equal((await media.prepare({ path: big, avatar: true })).mime, 'image/png')
    assert.deepEqual(calls[0].slice(0, 5), ['-s', 'format', 'png', '-Z', '288'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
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
      if (/ready\(\)/.test(s)) return cb(null, '3 true\n', '')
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
    assert.match((await status('3 false')).reason, /Accessibility/)
    assert.deepEqual(await status('3 true'), { available: true })
    // A slow helper: the page's read comes back "checking" at once, then the answer is cached.
    const slow = createReactor({ messages: make(), platform: 'darwin', home: fx.home, exec: probe('3 true', 80) })
    assert.equal((await slow.statusNow({ waitMs: 0 })).checking, true)
    await new Promise((r) => setTimeout(r, 120))
    assert.deepEqual(await slow.statusNow({ waitMs: 0 }), { available: true })
  } finally {
    rmSync(join(fx.home, 'Applications'), { recursive: true, force: true })
  }
})

test('files: a photo or video whose original is in iCloud is shown from the picture Messages kept', () => {
  const m = make()
  const previews = join(fx.home, 'Library', 'Messages', 'Caches', 'Previews', 'Attachments', 'a')
  assert.equal(m.attachmentFile(3).missing, true)
  mkdirSync(previews, { recursive: true })
  writeFileSync(join(previews, 'gone-preview.ktx'), 'ktx')
  try {
    const f = m.attachmentFile(3)
    assert.equal(f.path, join(previews, 'gone-preview.ktx'))
    assert.equal(f.mime, 'image/ktx')
    assert.equal(f.name, 'gone.jpg')
    const a = m.getMessages(1, { limit: 50 }).messages.find((x) => x.id === 11).attachments[0]
    assert.equal(a.preview, true)
    assert.equal(a.missing, undefined)
    // The original, when it is here, is what is served.
    assert.equal(m.attachmentFile(2).preview, undefined)
    // An animated GIF's preview cannot be converted, so it stays "in iCloud".
    const db = new DatabaseSync(fx.file)
    db.prepare("UPDATE attachment SET mime_type = 'image/gif' WHERE ROWID = 3").run()
    db.close()
    assert.equal(m.attachmentFile(3).missing, true)
  } finally {
    rmSync(join(fx.home, 'Library', 'Messages', 'Caches'), { recursive: true, force: true })
  }
})

test('react setup: installs a missing or old helper, never rebuilds a current one, and asks macOS for the grant', async () => {
  const { createReactor } = await import('./react.ts')
  const appDir = join(fx.home, 'Applications', 'Totem Tapback.app')
  const rig = (first, installed = '3 false') => {
    let answer = first
    const ran = []
    const exec = (cmd, args, _opts, cb) => {
      const what = cmd === 'osascript' ? 'osascript' : cmd === 'open' ? args[0] : args[0].split('/').pop()
      return { stdin: { end(script) {
        ran.push(/askForAccess/.test(script) ? 'ask' : 'probe')
        // A dialog nobody has answered holds every Apple event until its timeout.
        if (answer === 'stuck') setTimeout(() => cb(Object.assign(new Error(), { killed: true })), 20)
        else if (answer === 'denied') setTimeout(() => cb(new Error('x'), '', 'Not authorized to send Apple events (-1743)'), 0)
        else setTimeout(() => cb(null, `${answer}\n`, ''), 0)
      } }, ...(cmd === 'osascript' ? {} : (ran.push(what), what === 'install.ts' && (mkdirSync(appDir, { recursive: true }), answer = installed), setTimeout(() => cb(null, '', ''), 0), {})) }
    }
    return { ran, reactor: createReactor({ messages: make(), platform: 'darwin', home: fx.home, exec, sleep: async () => {} }), says: (next) => { answer = next } }
  }
  try {
    const fresh = rig('')
    // Two presses are one install.
    const [one, two] = await Promise.all([fresh.reactor.setup(), fresh.reactor.setup()])
    assert.equal(one.step, 'allow')
    assert.deepEqual(two, one)
    assert.equal(fresh.ran.filter((x) => x === 'install.ts').length, 1)
    assert.ok(fresh.ran.some((x) => /Privacy_Accessibility/.test(x)) && fresh.ran.includes('ask'))

    // Installed, current, not allowed: rebuilding it would lose its place in the list.
    const current = rig('3 false')
    assert.equal((await current.reactor.setup()).step, 'allow')
    assert.ok(!current.ran.includes('install.ts'))
    current.says('3 true')
    assert.equal((await current.reactor.setup()).available, true)

    const old = rig('2 true')
    assert.equal((await old.reactor.setup()).step, 'allow')
    assert.ok(old.ran.includes('install.ts'))

    // The Mac's first dialog is waiting on him: installed, and told to look there.
    rmSync(appDir, { recursive: true, force: true })
    const held = rig('', 'stuck')
    const waiting = await held.reactor.setup()
    assert.equal(waiting.step, 'waiting')
    assert.match(waiting.reason, /dialog/)
    // Once he answers it, the helper asks for its place on the list, which the dialog had held up.
    held.says('3 false')
    const asked = () => held.ran.filter((x) => x === 'ask').length
    assert.equal(asked(), 1)
    assert.equal((await held.reactor.status({ fresh: true })).step, 'allow')
    await held.reactor.status({ fresh: true })
    assert.equal(asked(), 2)
    // Refused, the fix is the Automation list, not the Accessibility switch.
    held.says('denied')
    const denied = await held.reactor.status({ fresh: true })
    assert.equal(denied.step, 'waiting')
    assert.match(denied.reason, /Automation.*System Events/)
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
    if (/ready\(\)/.test(s)) return cb(null, '3 true\n', '')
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
    if (/ready\(\)/.test(s)) return cb(null, '3 true\n', '')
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
