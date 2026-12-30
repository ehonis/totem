// Contacts, read straight from the Contacts app's own databases.
//
// macOS keeps one Core Data store per account under
// ~/Library/Application Support/AddressBook/Sources/<uuid>/AddressBook-v22.abcddb,
// plus a merged one at the top level. Read them all, read-only, and merge people
// who appear in more than one (the same iCloud card is often in both).
//
// The main job is naming message threads: chat.db knows "+15551234567", not
// "Mom". Phone numbers are matched on their last ten digits, so "+1 (555)
// 123-4567", "5551234567" and "+15551234567" are the same person; anything
// shorter (a short code like 12345) has to match exactly.

import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SharedPhoto } from './shared-photos.ts'

const DB_NAME = 'AddressBook-v22.abcddb'

export function phoneKey(value) {
  const digits = String(value || '').replace(/\D/g, '')
  if (!digits) return ''
  return digits.length >= 10 ? digits.slice(-10) : digits
}

export function handleKey(handle) {
  const h = String(handle || '').trim()
  if (!h) return ''
  if (h.includes('@')) return h.toLowerCase()
  return phoneKey(h)
}

// The whole number, for what a last-ten-digits match is too loose for: "+44 555 010
// 2001" and "+1 555 010 2001" are two people. Ten bare digits are read as +1.
export function exactKey(handle) {
  const h = String(handle || '').trim()
  if (h.includes('@')) return h.toLowerCase()
  const digits = h.replace(/\D/g, '')
  return digits.length === 10 && !h.startsWith('+') ? `1${digits}` : digits
}

// A card's picture as Contacts stores it: ZTHUMBNAILIMAGEDATA is a one-byte
// tag (0x01) and then a JPEG. Core Data keeps a larger one in a file of its own,
// and the column holds 0x02 and that file's name (externalFile). ZIMAGEDATA, the
// full image, is stored the same two ways and is the fallback.
export function imageFromBlob(blob) {
  if (!blob || blob.length < 64) return null
  let b = Buffer.isBuffer(blob) ? blob : Buffer.from(blob)
  if (b[0] === 0x01) b = b.subarray(1)
  if (b[0] === 0xFF && b[1] === 0xD8) return { data: b, mime: 'image/jpeg' }
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return { data: b, mime: 'image/png' }
  return null
}

// The file a 0x02 blob names, or null. The name is a UUID, so it cannot lead out of the folder.
function externalFile(db, blob) {
  if (!blob || blob[0] !== 0x02) return null
  const name = /^[0-9A-F-]{36}/i.exec(Buffer.from(blob).toString('latin1', 1, 37))?.[0]
  const path = name && join(dirname(db), '.AddressBook-v22_SUPPORT', '_EXTERNAL_DATA', name)
  return path && existsSync(path) ? { path } : null
}

function readPhoto({ file, pk }) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const cols = new Set(db.prepare('PRAGMA table_info(ZABCDRECORD)').all().map((c) => c.name))
    for (const c of ['ZTHUMBNAILIMAGEDATA', 'ZIMAGEDATA']) {
      if (!cols.has(c)) continue
      const blob = db.prepare(`SELECT ${c} b FROM ZABCDRECORD WHERE Z_PK = ?`).get(pk)?.b
      const img = imageFromBlob(blob) || externalFile(file, blob)
      if (img) return img
    }
    return null
  } finally {
    db.close()
  }
}

// "_$!<Mobile>!$_" is how Contacts stores its built-in labels.
const cleanLabel = (label) => (label ? String(label).replace(/^_\$!<(.+)>!\$_$/, '$1') : null)

export function contactDatabases(root) {
  const found = []
  if (existsSync(join(root, DB_NAME))) found.push(join(root, DB_NAME))
  const sources = join(root, 'Sources')
  if (existsSync(sources)) {
    for (const name of readdirSync(sources)) {
      const file = join(sources, name, DB_NAME)
      if (existsSync(file)) found.push(file)
    }
  }
  return found
}

function readOne(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const people = new Map()
    for (const r of db.prepare(`
      SELECT Z_PK id, ZFIRSTNAME first, ZLASTNAME last, ZORGANIZATION org, ZNICKNAME nick
      FROM ZABCDRECORD
      WHERE ZFIRSTNAME IS NOT NULL OR ZLASTNAME IS NOT NULL OR ZORGANIZATION IS NOT NULL
    `).all()) {
      const name = [r.first, r.last].filter(Boolean).join(' ').trim() || r.org || r.nick
      if (!name) continue
      people.set(r.id, { name, nickname: r.nick || null, organization: r.org || null, phones: [], emails: [] })
    }
    // Which cards carry a picture. Only the row is remembered; the bytes are
    // read when the picture is asked for.
    const cols = new Set(db.prepare('PRAGMA table_info(ZABCDRECORD)').all().map((c) => c.name))
    const picCols = ['ZTHUMBNAILIMAGEDATA', 'ZIMAGEDATA'].filter((c) => cols.has(c))
    for (const c of picCols) {
      for (const r of db.prepare(`SELECT Z_PK id, length(${c}) size, CASE WHEN substr(${c}, 1, 1) = x'02' THEN ${c} END ref FROM ZABCDRECORD WHERE ${c} IS NOT NULL`).all()) {
        const p = people.get(r.id)
        if (p && !p.photoRef && (r.ref ? externalFile(file, r.ref) : Number(r.size) > 64)) Object.defineProperty(p, 'photoRef', { value: { file, pk: r.id }, enumerable: false })
      }
    }
    for (const r of db.prepare('SELECT ZOWNER owner, ZFULLNUMBER number, ZLABEL label FROM ZABCDPHONENUMBER').all()) {
      const p = people.get(r.owner)
      if (p && r.number) p.phones.push({ number: r.number, label: cleanLabel(r.label) })
    }
    for (const r of db.prepare('SELECT ZOWNER owner, ZADDRESS address, ZLABEL label FROM ZABCDEMAILADDRESS').all()) {
      const p = people.get(r.owner)
      if (p && r.address) p.emails.push({ address: r.address, label: cleanLabel(r.label) })
    }
    return [...people.values()]
  } finally {
    db.close()
  }
}

export function createContacts({ root, shared, ttlMs = 60_000, now = Date.now }: { root?: string; shared?: { for: (key: string) => SharedPhoto | null }; ttlMs?: number; now?: () => number } = {}) {
  let cache = null

  // A change sits in the -wal until Contacts folds it into the store.
  function stamp(files) {
    return files.flatMap((f) => [f, `${f}-wal`]).map((f) => { try { return statSync(f).mtimeMs } catch { return 0 } }).join(',')
  }

  function load() {
    if (cache && now() - cache.at < ttlMs) return cache
    const files = contactDatabases(root)
    const mark = stamp(files)
    if (cache && cache.mark === mark) { cache.at = now(); return cache }
    // Merge on name plus any shared phone/email, so the same card read from two
    // stores is one person with the union of their numbers.
    const merged = []
    const byHandle = new Map()
    for (const file of files) {
      for (const person of readOne(file)) {
        const keys = [...person.phones.map((p) => handleKey(p.number)), ...person.emails.map((e) => handleKey(e.address))].filter(Boolean)
        const twin = keys.map((k) => byHandle.get(k)).find((p) => p && p.name === person.name)
        const target = twin || person
        if (twin) {
          if (!twin.photoRef && person.photoRef) Object.defineProperty(twin, 'photoRef', { value: person.photoRef, enumerable: false })
          for (const ph of person.phones) if (!twin.phones.some((x) => handleKey(x.number) === handleKey(ph.number))) twin.phones.push(ph)
          for (const em of person.emails) if (!twin.emails.some((x) => handleKey(x.address) === handleKey(em.address))) twin.emails.push(em)
        } else {
          merged.push(person)
        }
        for (const k of keys) if (!byHandle.has(k)) byHandle.set(k, target)
      }
    }
    cache = { at: now(), mark, people: merged, byHandle, files: files.length, photos: new Map() }
    return cache
  }
  const personFor = (handle) => { const key = handleKey(handle); return key ? load().byHandle.get(key) || null : null }

  // The photo someone shares through iMessage, under any number or address on their card.
  function sharedBy(person) {
    const found = shared ? [...person.phones.map((p) => p.number), ...person.emails.map((e) => e.address)].map((h) => shared.for(exactKey(h))).filter(Boolean) : []
    return found.find((p) => p.answered) || found[0] || null
  }
  // A number on no card shows one only once the owner has answered Messages'
  // question about it: a stranger does not get to pick a face here.
  function sharedPhoto(person, handle) {
    const own = person && sharedBy(person)
    if (own) return own
    const theirs = shared?.for(exactKey(handle))
    return theirs?.answered ? theirs : null
  }
  function cardPhoto(person) {
    if (!person?.photoRef) return null
    const photos = load().photos
    const known = photos.get(person)
    if (known === undefined || (known?.path && !existsSync(known.path))) {
      let img = null
      try { img = readPhoto(person.photoRef) } catch { img = null }
      photos.set(person, img)
    }
    return photos.get(person)
  }

  return {
    available: () => contactDatabases(root).length > 0,
    count: () => load().people.length,
    nameFor(handle) {
      return personFor(handle)?.name || null
    },
    hasPhoto(handle) {
      const person = personFor(handle)
      return !!(person?.photoRef || sharedPhoto(person, handle))
    },
    // The picture for the person behind a handle: their card's, else the one they
    // share, as { data, mime } or { path }; or null.
    photoFor(handle) {
      const person = personFor(handle)
      return cardPhoto(person) || sharedPhoto(person, handle)
    },
    search(query, { limit = 20 } = {}) {
      const q = String(query || '').trim().toLowerCase()
      if (!q) return []
      const qPhone = phoneKey(q)
      const scored = []
      for (const p of load().people) {
        const name = p.name.toLowerCase()
        let score = 0
        if (name === q || (p.nickname || '').toLowerCase() === q) score = 3
        else if (name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q))) score = 2
        else if (name.includes(q) || (p.organization || '').toLowerCase().includes(q) || (p.nickname || '').toLowerCase().includes(q)) score = 1
        else if (qPhone.length >= 4 && p.phones.some((ph) => phoneKey(ph.number).includes(qPhone))) score = 1
        else if (q.includes('@') && p.emails.some((e) => e.address.toLowerCase().includes(q))) score = 1
        if (score) scored.push({ score, p })
      }
      scored.sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name))
      return scored.slice(0, limit).map((s) => ({ ...s.p, photo: !!(s.p.photoRef || sharedBy(s.p)) }))
    },
  }
}
