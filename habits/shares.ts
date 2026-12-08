// Shared habits: the owner shares a habit with a friend by name, and the friend
// opens one link (/share/<token>) to tick their own day and see the owner's.
//
// Kept out of data/habits.json on purpose: agents rewrite that file whole (HABIT_RULES)
// and the bridge re-normalises it on every read, so anything a friend logs there
// would be one careless rewrite from gone, and the owner's habits would gain entries
// that are not his. This file is the bridge's alone. Shape:
//
//   { people: [{ id, name, token, habitIds, createdAt, lastSeenAt }],
//     entries: { <personId>: { "YYYY-MM-DD": { <habitId>: count } } },
//     notes: { <personId>: { "YYYY-MM-DD": { <habitId>: "text" } } },
//     subscriptions: { <personId>: [{ id, endpoint, keys, createdAt, lastDeliveredAt }] },
//     sent: { <key>: "<ISO>" } }
//
// A token is the friend's whole credential: anyone holding the link can tick that
// friend's day, write their notes, and read the shared habits' check marks and the
// owner's notes on those habits for the last week (never numbers, descriptions or
// other habits). It is 80 random bits after a readable name, so it cannot be
// guessed; the owner can rotate it or remove the person to end the link.

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile, chmod, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
// "<name slug>-<16 base32 characters>"; the slug is cosmetic, the rest is the secret.
export const TOKEN_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*-)?[a-z2-7]{16}$/
const PERSON_ID_RE = /^p_[0-9a-f]{12}$/
const HABIT_ID_RE = /^[a-z0-9-]{1,64}$/
const MAX_PEOPLE = 50
const MAX_SUBS = 10
// Past this a day's mark is history: entries older than a year are dropped on write.
const KEEP_DAYS = 400
const SENT_KEEP_MS = 14 * 24 * 60 * 60 * 1000
export const NOTE_MAX = 500

const B32 = 'abcdefghijklmnopqrstuvwxyz234567'
function base32(bytes) {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

export function nameSlug(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20).replace(/-+$/, '')
}

export function cleanName(raw) {
  // One line, no control or format characters (bidi overrides would make a name
  // read as something else in the owner's notification).
  const name = String(raw ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40)
  if (!name) throw shareError('a name is required', 400)
  return name
}

export function makeToken(name, random = randomBytes) {
  const slug = nameSlug(name)
  const secret = base32(random(10)).slice(0, 16)
  return slug ? `${slug}-${secret}` : secret
}

// A friend's note for one habit-day: newlines kept (at most two in a row), other
// control and format characters dropped, so it reads in the owner's dashboard as typed.
export function cleanNote(raw) {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\p{Cf}]|(?![\n])\p{Cc}/gu, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, NOTE_MAX)
    .trim()
}

function shareError(message, status = 400) {
  const e: any = new Error(message)
  e.status = status
  return e
}

function emptyState() {
  return { people: [], entries: {}, notes: {}, subscriptions: {}, sent: {} }
}

// The file is the bridge's own, but read defensively all the same: anything that
// does not fit is dropped rather than trusted.
export function normalizeState(raw) {
  const state = emptyState()
  if (!raw || typeof raw !== 'object') return state
  const tokens = new Set()
  for (const p of Array.isArray(raw.people) ? raw.people : []) {
    if (!p || !PERSON_ID_RE.test(p.id) || typeof p.token !== 'string' || !TOKEN_RE.test(p.token)) continue
    if (tokens.has(p.token) || state.people.some((x) => x.id === p.id)) continue
    let name
    try { name = cleanName(p.name) } catch { continue }
    tokens.add(p.token)
    state.people.push({
      id: p.id,
      name,
      token: p.token,
      habitIds: [...new Set((Array.isArray(p.habitIds) ? p.habitIds : []).filter((h) => typeof h === 'string' && HABIT_ID_RE.test(h)))],
      createdAt: typeof p.createdAt === 'string' ? p.createdAt : new Date(0).toISOString(),
      lastSeenAt: typeof p.lastSeenAt === 'string' ? p.lastSeenAt : null,
    })
  }
  const known = new Set(state.people.map((p) => p.id))
  for (const [pid, days] of Object.entries(raw.entries && typeof raw.entries === 'object' ? raw.entries : {})) {
    if (!known.has(pid) || !days || typeof days !== 'object') continue
    const clean = {}
    for (const [date, day] of Object.entries(days)) {
      if (!DATE_RE.test(date) || !day || typeof day !== 'object') continue
      const d = {}
      for (const [hid, n] of Object.entries(day)) {
        const count = Math.min(Math.max(Math.round(Number(n)) || 0, 0), 50)
        if (HABIT_ID_RE.test(hid) && count > 0) d[hid] = count
      }
      if (Object.keys(d).length) clean[date] = d
    }
    state.entries[pid] = clean
  }
  for (const [pid, days] of Object.entries(raw.notes && typeof raw.notes === 'object' ? raw.notes : {})) {
    if (!known.has(pid) || !days || typeof days !== 'object') continue
    const clean = {}
    for (const [date, day] of Object.entries(days)) {
      if (!DATE_RE.test(date) || !day || typeof day !== 'object') continue
      const d = {}
      for (const [hid, text] of Object.entries(day)) {
        const note = typeof text === 'string' ? cleanNote(text) : ''
        if (HABIT_ID_RE.test(hid) && note) d[hid] = note
      }
      if (Object.keys(d).length) clean[date] = d
    }
    if (Object.keys(clean).length) state.notes[pid] = clean
  }
  for (const [pid, subs] of Object.entries(raw.subscriptions && typeof raw.subscriptions === 'object' ? raw.subscriptions : {})) {
    if (!known.has(pid) || !Array.isArray(subs)) continue
    state.subscriptions[pid] = subs.filter(validSubscription).slice(-MAX_SUBS).map((s) => ({
      id: String(s.id),
      endpoint: s.endpoint,
      keys: { p256dh: s.keys.p256dh, auth: s.keys.auth },
      createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date(0).toISOString(),
      lastDeliveredAt: typeof s.lastDeliveredAt === 'string' ? s.lastDeliveredAt : null,
    }))
  }
  for (const [key, at] of Object.entries(raw.sent && typeof raw.sent === 'object' ? raw.sent : {})) {
    if (typeof key === 'string' && key.length <= 200 && typeof at === 'string') state.sent[key] = at
  }
  return state
}

// The push services browsers subscribe through: Chrome and Edge's FCM, Firefox's
// autopush, Apple's, and Windows' WNS. A friend's endpoint is a URL the bridge will
// POST to, signed with the owner's VAPID key, so it must be one of these and never
// a host of the friend's choosing (a request to the box's own network).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/]
export const isPushHost = (host) => PUSH_HOSTS.some((re) => re.test(String(host || '').toLowerCase()))

// A Web Push subscription from a browser: an https endpoint at a known push service
// and its two keys. A push service that refuses it says so on the first send.
export function validSubscription(s) {
  if (!s || typeof s !== 'object' || typeof s.endpoint !== 'string' || s.endpoint.length > 1000) return false
  let url
  try { url = new URL(s.endpoint) } catch { return false }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !isPushHost(url.hostname)) return false
  const key = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9_\-=+/]+$/.test(v)
  return key(s.keys?.p256dh, 200) && key(s.keys?.auth, 100)
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return t.toISOString().slice(0, 10)
}

export function createHabitShares({ file, random = randomBytes, now = () => Date.now() }: { file?: string; random?: typeof randomBytes; now?: () => number } = {}) {
  let queue: Promise<unknown> = Promise.resolve()
  const serial = (fn: () => any): Promise<any> => {
    const next = queue.then(fn)
    queue = next.then(() => {}, () => {})
    return next
  }

  // The last state read or written, with the file's mtime then: a wrong token (an
  // unauthenticated request) costs a stat, not a read and parse. Handed out as a copy.
  // `gen` counts writes: a read that started before a write (byToken is not queued)
  // must not store what it read over the cache that write cleared, or a second write in
  // the same mtime tick and of the same size would be read back as the first.
  let cache = null
  let gen = 0
  async function read() {
    try {
      const g = gen
      const { mtimeMs, size } = await stat(file)
      if (cache && cache.mtimeMs === mtimeMs && cache.size === size) return structuredClone(cache.state)
      const state = normalizeState(JSON.parse(await readFile(file, 'utf8')))
      if (g === gen) cache = { mtimeMs, size, state: structuredClone(state) }
      return state
    } catch (e) {
      if (e?.code === 'ENOENT') { cache = null; return emptyState() }
      // A file that will not parse is not silently replaced: that would end every link.
      if (e instanceof SyntaxError) throw shareError('the shared habits file is not valid JSON', 500)
      throw e
    }
  }

  async function write(state) {
    const floor = new Date(now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10)
    for (const days of [...Object.values(state.entries), ...Object.values(state.notes)]) {
      for (const date of Object.keys(days)) if (date < floor) delete days[date]
    }
    const sentFloor = now() - SENT_KEEP_MS
    for (const [key, at] of Object.entries(state.sent)) if (!(Date.parse(at as string) >= sentFloor)) delete state.sent[key]
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
    // Holds every friend's link, so it is the owner's alone to read.
    await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
    await chmod(tmp, 0o600)
    await rename(tmp, file)
    gen++
    cache = null
  }

  const mutate = (fn) => serial(async () => {
    const state = await read()
    const out = await fn(state)
    await write(state)
    return out
  })

  const findPerson = (state, id) => {
    const p = state.people.find((x) => x.id === id)
    if (!p) throw shareError('unknown person', 404)
    return p
  }

  return {
    read: () => serial(read),

    // Share `habitId` with the person called `name`, making them (and their link)
    // when nobody by that name exists yet. Names match without case.
    share: ({ habitId, name }) => mutate((state) => {
      if (typeof habitId !== 'string' || !HABIT_ID_RE.test(habitId)) throw shareError('unknown habit')
      const clean = cleanName(name)
      let person = state.people.find((p) => p.name.toLowerCase() === clean.toLowerCase())
      let created = false
      if (!person) {
        if (state.people.length >= MAX_PEOPLE) throw shareError(`at most ${MAX_PEOPLE} people`)
        let token
        do token = makeToken(clean, random)
        while (state.people.some((p) => p.token === token))
        person = {
          id: `p_${random(6).toString('hex')}`,
          name: clean,
          token,
          habitIds: [],
          createdAt: new Date(now()).toISOString(),
          lastSeenAt: null,
        }
        state.people.push(person)
        created = true
      }
      if (!person.habitIds.includes(habitId)) person.habitIds.push(habitId)
      return { person: { ...person }, created }
    }),

    // Stop sharing one habit with one person. Their link stays (it may carry other
    // habits, and re-sharing later should not need a new link); their marks stay too.
    unshare: ({ habitId, personId }) => mutate((state) => {
      const person = findPerson(state, personId)
      person.habitIds = person.habitIds.filter((h) => h !== habitId)
      return { person: { ...person } }
    }),

    // End a person's link for good, with their marks and devices.
    removePerson: (personId) => mutate((state) => {
      findPerson(state, personId)
      state.people = state.people.filter((p) => p.id !== personId)
      delete state.entries[personId]
      delete state.notes[personId]
      delete state.subscriptions[personId]
      return { removed: personId }
    }),

    // A new link for the same person; the old one stops working at once. Their
    // devices are dropped too, since they were subscribed through the old link.
    rotate: (personId) => mutate((state) => {
      const person = findPerson(state, personId)
      let token
      do token = makeToken(person.name, random)
      while (state.people.some((p) => p.token === token))
      person.token = token
      delete state.subscriptions[personId]
      return { person: { ...person } }
    }),

    // A habit deleted from the tracker: drop it from every share and every mark.
    forgetHabit: (habitId) => mutate((state) => {
      for (const p of state.people) p.habitIds = p.habitIds.filter((h) => h !== habitId)
      for (const days of [...Object.values(state.entries), ...Object.values(state.notes)]) {
        for (const [date, day] of Object.entries(days)) {
          delete day[habitId]
          if (!Object.keys(day).length) delete days[date]
        }
      }
    }),

    byToken: async (token) => {
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null
      // Not queued behind writes: a read of the cached state, or of the file as it is.
      const state = await read()
      return state.people.find((p) => p.token === token) || null
    },

    // Set one person's count for one habit-day. Returns the count before and after.
    setEntry: ({ personId, habitId, date, count }) => mutate((state) => {
      const person = findPerson(state, personId)
      if (!person.habitIds.includes(habitId)) throw shareError('that habit is not shared with you', 403)
      if (!DATE_RE.test(String(date))) throw shareError('date must be YYYY-MM-DD')
      const n = Math.min(Math.max(Math.round(Number(count)), 0), 50)
      if (!Number.isFinite(n)) throw shareError('count must be a number')
      const days = (state.entries[personId] ||= {})
      const before = days[date]?.[habitId] || 0
      if (n > 0) (days[date] ||= {})[habitId] = n
      else if (days[date]) {
        delete days[date][habitId]
        if (!Object.keys(days[date]).length) delete days[date]
      }
      return { before, after: n }
    }),

    // Set (or, with an empty note, clear) one person's note for one habit-day.
    setNote: ({ personId, habitId, date, note }) => mutate((state) => {
      const person = findPerson(state, personId)
      if (!person.habitIds.includes(habitId)) throw shareError('that habit is not shared with you', 403)
      if (!DATE_RE.test(String(date))) throw shareError('date must be YYYY-MM-DD')
      const text = cleanNote(note)
      const days = (state.notes[personId] ||= {})
      if (text) (days[date] ||= {})[habitId] = text
      else if (days[date]) {
        delete days[date][habitId]
        if (!Object.keys(days[date]).length) delete days[date]
      }
      if (!Object.keys(days).length) delete state.notes[personId]
      return { note: text }
    }),

    // When the person last opened their link, at most one write per ten minutes.
    touch: (personId) => serial(async () => {
      const state = await read()
      const p = state.people.find((x) => x.id === personId)
      if (!p) return
      if (p.lastSeenAt && now() - Date.parse(p.lastSeenAt) < 10 * 60 * 1000) return
      p.lastSeenAt = new Date(now()).toISOString()
      await write(state)
    }),

    subscribe: ({ personId, subscription }) => mutate((state) => {
      findPerson(state, personId)
      if (!validSubscription(subscription)) throw shareError('not a push subscription')
      const list = (state.subscriptions[personId] ||= []).filter((s) => s.endpoint !== subscription.endpoint)
      list.push({
        id: random(6).toString('hex'),
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
        createdAt: new Date(now()).toISOString(),
        lastDeliveredAt: null,
      })
      state.subscriptions[personId] = list.slice(-MAX_SUBS)
      return { devices: state.subscriptions[personId].length }
    }),

    unsubscribe: ({ personId, endpoint }) => mutate((state) => {
      const list = state.subscriptions[personId] || []
      state.subscriptions[personId] = list.filter((s) => s.endpoint !== endpoint)
      return { devices: state.subscriptions[personId].length }
    }),

    // After a send: a gone device is dropped, a delivered one stamped.
    recordDelivery: ({ personId, id, gone }) => mutate((state) => {
      const list = state.subscriptions[personId] || []
      if (gone) state.subscriptions[personId] = list.filter((s) => s.id !== id)
      else {
        const s = list.find((x) => x.id === id)
        if (s) s.lastDeliveredAt = new Date(now()).toISOString()
      }
    }),

    // True the first time `key` is claimed (within two weeks): one push per
    // habit-day however often it is ticked and unticked.
    claimSent: (key) => mutate((state) => {
      if (state.sent[key]) return false
      state.sent[key] = new Date(now()).toISOString()
      return true
    }),
  }
}

// ---- What a friend's page shows ---------------------------------------------

// Counts per day for one habit from the owner's entries (habits.json shape) or a
// person's (this file's shape), over [from, to].
function countsFor(read, from, to) {
  const out = {}
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const n = read(d)
    if (n > 0) out[d] = n
  }
  return out
}

// The habits a person may see right now: shared with them, still in the tracker,
// not archived, and not a group (a group has no check of its own).
export function visibleHabits(person, habits) {
  const groups = new Set(habits.filter((h) => h.parentId && !h.archived).map((h) => h.parentId))
  return person.habitIds
    .map((id) => habits.find((h) => h.id === id))
    .filter((h) => h && !h.archived && !groups.has(h.id))
}

export const SHARE_DAYS = 70
// How far back a friend may tick or untick their own day: today and the six before.
export const SHARE_EDIT_DAYS = 7

// Notes per day for one habit over [from, to], skipping days without one.
function notesFor(read, from, to) {
  const out = {}
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const text = read(d)
    if (typeof text === 'string' && text.trim()) out[d] = text.trim().slice(0, NOTE_MAX)
  }
  return out
}

export function sharePayload({ person, habitsState, shareState, today, ownerName }) {
  const from = addDays(today, -(SHARE_DAYS - 1))
  // Notes only for the days the friend can pick: the owner's are his own words.
  const notesFrom = addDays(today, -(SHARE_EDIT_DAYS - 1))
  const mine = shareState.entries[person.id] || {}
  const myNotes = shareState.notes?.[person.id] || {}
  return {
    owner: ownerName,
    you: person.name,
    today,
    editFrom: addDays(today, -(SHARE_EDIT_DAYS - 1)),
    devices: (shareState.subscriptions[person.id] || []).length,
    habits: visibleHabits(person, habitsState.habits).map((h) => ({
      id: h.id,
      name: h.name,
      color: h.color,
      cadence: h.cadence,
      target: h.target,
      when: h.when,
      // Check marks, and the day's note on this habit for the last week. The owner's
      // numbers, description and other habits stay his.
      owner: countsFor((d) => habitsState.entries[d]?.[h.id]?.count || 0, from, today),
      you: countsFor((d) => mine[d]?.[h.id] || 0, from, today),
      ownerNotes: notesFor((d) => habitsState.entries[d]?.[h.id]?.note, notesFrom, today),
      youNotes: notesFor((d) => myNotes[d]?.[h.id], notesFrom, today),
    })),
  }
}

// The owner's view of everyone he shares with: who, their link, which habits, and
// their marks for the last SHARE_DAYS days.
export function ownerSharesPayload({ shareState, today, baseUrl }) {
  const from = addDays(today, -(SHARE_DAYS - 1))
  return {
    today,
    people: shareState.people.map((p) => {
      const days = {}
      for (const [date, day] of Object.entries(shareState.entries[p.id] || {})) if (date >= from && date <= today) days[date] = day
      const notes = {}
      for (const [date, day] of Object.entries(shareState.notes?.[p.id] || {})) if (date >= from && date <= today) notes[date] = day
      return {
        id: p.id,
        name: p.name,
        url: `${baseUrl}/share/${p.token}`,
        path: `/share/${p.token}`,
        habitIds: p.habitIds,
        createdAt: p.createdAt,
        lastSeenAt: p.lastSeenAt,
        devices: (shareState.subscriptions[p.id] || []).length,
        entries: days,
        notes,
      }
    }),
  }
}

export { addDays as shareAddDays }
