// Run with: node --test habits/shares.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { createHabitShares, makeToken, TOKEN_RE, cleanName, cleanNote, normalizeState, sharePayload, ownerSharesPayload, visibleHabits, validSubscription } from './shares.ts'
import { dayWords, createHabitShareRoutes } from './share-http.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'totem-shares-'))
  return { dir, file: join(dir, 'habit-shares.json'), done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a token is a readable name and 80 random bits', () => {
  const t = makeToken('Alex')
  assert.match(t, /^alex-[a-z2-7]{16}$/)
  assert.ok(TOKEN_RE.test(t))
  assert.match(makeToken('Zoë-Anne O\'Brien'), /^zoe-anne-o-brien-[a-z2-7]{16}$/)
  assert.match(makeToken('李'), /^[a-z2-7]{16}$/, 'no slug when the name has no ASCII')
  assert.notEqual(makeToken('Alex'), makeToken('Alex'))
  assert.equal(TOKEN_RE.test('alex'), false)
  assert.equal(TOKEN_RE.test('../api/threads'), false)
})

test('names are one clean line', () => {
  assert.equal(cleanName('  Alex \n  Smith '), 'Alex Smith')
  assert.equal(cleanName('Al\u202eex'), 'Alex', 'bidi overrides are dropped')
  assert.throws(() => cleanName('   '), /name is required/)
  assert.equal(cleanName('x'.repeat(80)).length, 40)
})

test('sharing makes one person per name, case-insensitively, with one link', async () => {
  const f = fresh()
  try {
    const s = createHabitShares({ file: f.file })
    const a = await s.share({ habitId: 'no-hangs', name: 'Alex' })
    assert.equal(a.created, true)
    const b = await s.share({ habitId: 'read', name: 'alex' })
    assert.equal(b.created, false)
    assert.equal(b.person.token, a.person.token)
    assert.deepEqual(b.person.habitIds, ['no-hangs', 'read'])
    await s.share({ habitId: 'no-hangs', name: 'Alex' })
    const state = await s.read()
    assert.equal(state.people.length, 1)
    assert.deepEqual(state.people[0].habitIds, ['no-hangs', 'read'], 'sharing twice adds nothing')
    assert.equal((statSync(f.file).mode & 0o777).toString(8), '600', 'the links are the owner\'s alone')
    assert.equal((await s.byToken(a.person.token)).id, a.person.id)
    assert.equal(await s.byToken(a.person.token.slice(0, -1) + (a.person.token.endsWith('a') ? 'b' : 'a')), null)
    assert.equal(await s.byToken('nope'), null)
  } finally { f.done() }
})

test('a friend sets only their own count, only on a shared habit', async () => {
  const f = fresh()
  try {
    const s = createHabitShares({ file: f.file })
    const { person } = await s.share({ habitId: 'no-hangs', name: 'Alex' })
    assert.deepEqual(await s.setEntry({ personId: person.id, habitId: 'no-hangs', date: '2026-11-27', count: 1 }), { before: 0, after: 1 })
    assert.deepEqual(await s.setEntry({ personId: person.id, habitId: 'no-hangs', date: '2026-11-27', count: 0 }), { before: 1, after: 0 })
    assert.deepEqual((await s.read()).entries[person.id], {}, 'an unticked day leaves nothing behind')
    await assert.rejects(s.setEntry({ personId: person.id, habitId: 'read', date: '2026-11-27', count: 1 }), /not shared/)
    await assert.rejects(s.setEntry({ personId: person.id, habitId: 'no-hangs', date: 'tomorrow', count: 1 }), /YYYY-MM-DD/)
    await assert.rejects(s.setEntry({ personId: person.id, habitId: 'no-hangs', date: '2026-11-27', count: 'x' }), /number/)
  } finally { f.done() }
})

test('concurrent writes all land', async () => {
  const f = fresh()
  try {
    const s = createHabitShares({ file: f.file })
    const { person } = await s.share({ habitId: 'h', name: 'Alex' })
    await Promise.all(Array.from({ length: 20 }, (_, i) => s.setEntry({ personId: person.id, habitId: 'h', date: `2026-11-${String(i + 1).padStart(2, '0')}`, count: 1 })))
    assert.equal(Object.keys((await s.read()).entries[person.id]).length, 20)
  } finally { f.done() }
})

test('unshare keeps the link; rotate replaces it and drops devices; remove ends it', async () => {
  const f = fresh()
  try {
    const s = createHabitShares({ file: f.file })
    const { person } = await s.share({ habitId: 'h', name: 'Alex' })
    await s.setEntry({ personId: person.id, habitId: 'h', date: '2026-11-02', count: 1 })
    await s.setEntry({ personId: person.id, habitId: 'h', date: '2026-11-01', count: 1 })
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'BEl6', auth: 'k1' } }
    assert.deepEqual(await s.subscribe({ personId: person.id, subscription: sub }), { devices: 1 })
    assert.deepEqual(await s.subscribe({ personId: person.id, subscription: sub }), { devices: 1 }, 'the same endpoint once')
    await s.unshare({ habitId: 'h', personId: person.id })
    let state = await s.read()
    assert.equal(state.people[0].token, person.token)
    assert.deepEqual(state.people[0].habitIds, [])
    await s.share({ habitId: 'h', name: 'Alex' })
    const { person: rotated } = await s.rotate(person.id)
    assert.notEqual(rotated.token, person.token)
    assert.equal(await s.byToken(person.token), null, 'the old link stops at once')
    state = await s.read()
    assert.equal(state.subscriptions[person.id], undefined)
    assert.equal(state.entries[person.id]['2026-11-01'].h, 1, 'marks survive a new link')
    await s.removePerson(person.id)
    state = await s.read()
    assert.equal(state.people.length, 0)
    assert.equal(state.entries[person.id], undefined)
  } finally { f.done() }
})

test('a deleted habit leaves every share and mark', async () => {
  const f = fresh()
  try {
    const s = createHabitShares({ file: f.file })
    const { person } = await s.share({ habitId: 'h', name: 'Alex' })
    await s.share({ habitId: 'g', name: 'Alex' })
    await s.setEntry({ personId: person.id, habitId: 'h', date: '2026-11-02', count: 1 })
    await s.setEntry({ personId: person.id, habitId: 'g', date: '2026-11-02', count: 1 })
    await s.forgetHabit('h')
    const state = await s.read()
    assert.deepEqual(state.people[0].habitIds, ['g'])
    assert.deepEqual(state.entries[person.id], { '2026-11-02': { g: 1 } })
  } finally { f.done() }
})

test('claimSent says yes once per key', async () => {
  const f = fresh()
  try {
    const s = createHabitShares({ file: f.file })
    assert.equal(await s.claimSent('k'), true)
    assert.equal(await s.claimSent('k'), false)
  } finally { f.done() }
})

test('a file that will not parse is refused, not replaced', async () => {
  const f = fresh()
  try {
    writeFileSync(f.file, '{ not json')
    const s = createHabitShares({ file: f.file })
    await assert.rejects(s.share({ habitId: 'h', name: 'Alex' }), /not valid JSON/)
    assert.equal(readFileSync(f.file, 'utf8'), '{ not json')
  } finally { f.done() }
})

test('only a known push service, over https, with both keys', () => {
  const keys = { p256dh: 'BEl6-_', auth: 'a1' }
  for (const ok of ['https://web.push.apple.com/x', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-bl2p.notify.windows.com/w/?token=x']) {
    assert.equal(validSubscription({ endpoint: ok, keys }), true, ok)
  }
  // A friend's endpoint is a URL the bridge POSTs to: never a host of their choosing.
  for (const bad of ['https://push.example/x', 'http://web.push.apple.com/x', 'https://web.push.apple.com.evil.example/x', 'https://127.0.0.1/x', 'https://web.push.apple.com:8443/x', 'https://u:p@web.push.apple.com/x', 'https://evilfcm.googleapis.com.example/x']) {
    assert.equal(validSubscription({ endpoint: bad, keys }), false, bad)
  }
  assert.equal(validSubscription({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'a' } }), false)
  assert.equal(validSubscription({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: '<script>', auth: 'b' } }), false)
})

test('a wrong token reads the cached state, and a write is seen at once', async () => {
  const f = fresh()
  try {
    const s = createHabitShares({ file: f.file })
    const { person } = await s.share({ habitId: 'h', name: 'Alex' })
    assert.equal((await s.byToken(person.token)).id, person.id)
    const { person: next } = await s.rotate(person.id)
    assert.equal(await s.byToken(person.token), null, 'the cache never serves an old token after a write')
    assert.equal((await s.byToken(next.token)).id, person.id)
    // A copy each time: a caller changing what it got cannot change the store.
    ;(await s.read()).people[0].name = 'Mallory'
    assert.equal((await s.read()).people[0].name, 'Alex')
  } finally { f.done() }
})

const HABITS = [
  { id: 'no-hangs', name: 'No hangs', color: '#5b8cff', cadence: 'daily', target: 1, when: 'night', description: 'private words', archived: false },
  { id: 'routine', name: 'Routine', color: '#40c463', cadence: 'daily', target: 1, when: 'any', archived: false },
  { id: 'stretch', name: 'Stretch', color: '#40c463', cadence: 'daily', target: 1, when: 'any', parentId: 'routine', archived: false },
  { id: 'old', name: 'Old', color: '#40c463', cadence: 'daily', target: 1, when: 'any', archived: true },
]

test('a friend sees check marks of shared, live, non-group habits, and their notes for the last week', () => {
  const person = { id: 'p_000000000001', name: 'Alex', token: 'alex-aaaaaaaaaaaaaaaa', habitIds: ['no-hangs', 'routine', 'old', 'gone', 'stretch'] }
  assert.deepEqual(visibleHabits(person, HABITS).map((h) => h.id), ['no-hangs', 'stretch'])
  const out = sharePayload({
    person,
    habitsState: { habits: HABITS, entries: {
      '2026-11-27': { 'no-hangs': { count: 1, note: 'Climbed instead', value: 9 }, routine: { count: 1, note: 'secret note' } },
      '2026-11-26': { 'no-hangs': { count: 0, skipped: true, note: '  ' } },
      '2026-11-21': { 'no-hangs': { count: 1, note: 'secret, older than the week' } },
      '2026-01-01': { 'no-hangs': { count: 1 } },
    } },
    shareState: { people: [person], entries: { [person.id]: { '2026-11-28': { 'no-hangs': 1 } } }, notes: { [person.id]: { '2026-11-25': { 'no-hangs': 'Sore fingers' } } }, subscriptions: {}, sent: {} },
    today: '2026-11-28',
    ownerName: 'Sam',
  })
  assert.equal(out.owner, 'Sam')
  assert.equal(out.editFrom, '2026-11-22')
  const h = out.habits[0]
  assert.deepEqual(h.owner, { '2026-11-21': 1, '2026-11-27': 1 }, 'counts only, inside the window')
  assert.deepEqual(h.you, { '2026-11-28': 1 })
  assert.deepEqual(h.ownerNotes, { '2026-11-27': 'Climbed instead' }, 'this habit\'s notes, only for the days the friend can pick')
  assert.deepEqual(h.youNotes, { '2026-11-25': 'Sore fingers' })
  assert.equal(JSON.stringify(out).includes('secret'), false)
  assert.equal(JSON.stringify(out).includes('private words'), false)
  assert.equal('description' in h, false)
})

test('a friend\'s note: set, cleaned, cleared, and gone with the habit or the person', async () => {
  assert.equal(cleanNote('  Climbed\r\n\n\n\ninstead\u202e \t ok '), 'Climbed\n\ninstead ok')
  assert.equal(cleanNote('x'.repeat(900)).length, 500)
  assert.equal(cleanNote(null), '')
  const f = fresh()
  try {
    const s = createHabitShares({ file: f.file })
    const { person } = await s.share({ habitId: 'no-hangs', name: 'Alex' })
    await s.share({ habitId: 'read', name: 'Alex' })
    assert.deepEqual(await s.setNote({ personId: person.id, habitId: 'no-hangs', date: '2026-11-27', note: ' Climbed instead ' }), { note: 'Climbed instead' })
    await s.setNote({ personId: person.id, habitId: 'read', date: '2026-11-27', note: 'Two chapters' })
    await assert.rejects(s.setNote({ personId: person.id, habitId: 'water', date: '2026-11-27', note: 'x' }), /not shared/)
    await assert.rejects(s.setNote({ personId: person.id, habitId: 'no-hangs', date: 'tuesday', note: 'x' }), /YYYY-MM-DD/)
    let state = await s.read()
    assert.deepEqual(state.notes[person.id], { '2026-11-27': { 'no-hangs': 'Climbed instead', read: 'Two chapters' } })
    // An empty note clears it; the day goes once nothing is left on it.
    await s.setNote({ personId: person.id, habitId: 'read', date: '2026-11-27', note: '' })
    await s.forgetHabit('no-hangs')
    state = await s.read()
    assert.equal(state.notes[person.id], undefined)
    await s.setNote({ personId: person.id, habitId: 'read', date: '2026-11-28', note: 'More' })
    await s.removePerson(person.id)
    assert.deepEqual((await s.read()).notes, {})
  } finally { f.done() }
})

test('notes in the file are read defensively', () => {
  const person = { id: 'p_000000000001', name: 'Alex', token: 'alex-aaaaaaaaaaaaaaaa', habitIds: ['no-hangs'] }
  const state = normalizeState({
    people: [person],
    notes: {
      [person.id]: { '2026-11-27': { 'no-hangs': ' ok\u202e ', 'Bad Id': 'x', read: 7 }, nope: { 'no-hangs': 'x' }, '2026-11-26': { 'no-hangs': '   ' } },
      p_999999999999: { '2026-11-27': { 'no-hangs': 'stranger' } },
    },
  })
  assert.deepEqual(state.notes, { [person.id]: { '2026-11-27': { 'no-hangs': 'ok' } } })
})

test('the owner sees each person with a full link', () => {
  const person = { id: 'p_000000000001', name: 'Alex', token: 'alex-aaaaaaaaaaaaaaaa', habitIds: ['no-hangs'], createdAt: 'x', lastSeenAt: null }
  const out = ownerSharesPayload({ shareState: { people: [person], entries: {}, subscriptions: { [person.id]: [{}] }, sent: {} }, today: '2026-11-28', baseUrl: 'https://totem.example.com' })
  assert.equal(out.people[0].url, 'https://totem.example.com/share/alex-aaaaaaaaaaaaaaaa')
  assert.equal(out.people[0].devices, 1)
})

test('days in words, from the page\'s today', () => {
  assert.equal(dayWords('2026-11-28', '2026-11-28', 'night'), 'tonight')
  assert.equal(dayWords('2026-11-27', '2026-11-28', 'night'), 'last night')
  assert.equal(dayWords('2026-11-27', '2026-11-28', 'any'), 'yesterday')
  assert.equal(dayWords('2026-11-25', '2026-11-28', 'any'), 'on Wednesday')
})

// What the friend's browser is sent for /share/_/app.js or /share/sw.js: the share
// page's TypeScript with its types stripped, a classic script. Unerasable syntax in
// app.ts or sw.ts fails here, not on the friend's page.
async function served(path: string) {
  const routes = createHabitShareRoutes({ shares: {}, readHabits: async () => ({}), today: () => '2026-11-28', sendPush: null, pushPayload: null, notifyOwner: null })
  let status = 0
  let headers: Record<string, string> = {}
  let body = ''
  const res: any = { headersSent: false, writeHead(s, h) { status = s; headers = h }, end(b) { body = b ? String(b) : '' } }
  assert.equal(await routes.handlePublic({ url: path, method: 'GET', headers: {} }, res), true)
  return { status, headers, body }
}

test('the page script and its worker are served as plain JavaScript', async () => {
  for (const [path, source] of [['/share/_/app.js', 'app.ts'], ['/share/sw.js', 'sw.ts']]) {
    const r = await served(path)
    assert.equal(r.status, 200, path)
    assert.equal(r.headers['content-type'], 'text/javascript; charset=utf-8', path)
    assert.equal(r.headers['cache-control'], 'no-cache', path)
    // Parses as a classic script (a module's import or export would throw here).
    new vm.Script(r.body, { filename: path })
    assert.doesNotMatch(r.body, /\bdeclare (const|global)\b|\bas HTML\w+Element\b|: (string|unknown)\b/,`${path} keeps no type syntax`)
    // Only types were blanked: the lines stay where the .ts file has them.
    assert.equal(r.body.split('\n').length, readFileSync(join(HERE, 'share-page', source), 'utf8').split('\n').length)
  }
  assert.equal((await served('/share/_/app.ts')).status, 404, 'the source is not a URL')
  assert.equal((await served('/share/_/constructor')).status, 404, 'only the listed assets')
})

test('the page\'s day logic', async () => {
  const ctx: any = { globalThis: {} }
  ctx.globalThis = ctx
  vm.runInNewContext((await served('/share/_/app.js')).body, ctx)
  const L = ctx.ShareLogic
  const daily = { cadence: 'daily', target: 1, when: 'night' }
  const days = { '2026-11-27': 1, '2026-11-26': 1, '2026-11-24': 1 }
  assert.equal(L.streak(daily, days, '2026-11-28'), 2, 'today still open: counts back from yesterday')
  assert.equal(L.streak(daily, { ...days, '2026-11-28': 1 }, '2026-11-28'), 3)
  assert.equal(L.streak(daily, {}, '2026-11-28'), 0)
  assert.equal(L.primaryDay(daily, {}, '2026-11-28', 9), '2026-11-27', 'a night habit in the morning is last night')
  assert.equal(L.primaryDay(daily, { '2026-11-27': 1 }, '2026-11-28', 9), '2026-11-28')
  assert.equal(L.primaryDay(daily, {}, '2026-11-28', 20), '2026-11-28')
  assert.equal(L.primaryDay({ ...daily, when: 'any' }, {}, '2026-11-28', 9), '2026-11-28')
  assert.equal(L.nextCount(daily, 0), 1)
  assert.equal(L.nextCount(daily, 1), 0)
  const water = { cadence: 'daily', target: 3 }
  assert.equal(L.nextCount(water, 2), 3)
  assert.equal(L.nextCount(water, 3), 0)
  const weekly = { cadence: 'weekly', target: 3 }
  // 2026-11-23 is a Monday.
  assert.equal(L.periodTotal(weekly, { '2026-11-22': 1, '2026-11-23': 1, '2026-11-25': 1 }, '2026-11-28'), 2)
  assert.equal(L.doneOn(weekly, { '2026-11-25': 1 }, '2026-11-25'), true)
  // The page opens on last night only when every card would.
  const night = { ...daily, you: {} }
  assert.equal(L.startDay([night], '2026-11-28', 9), '2026-11-27')
  assert.equal(L.startDay([night, { ...daily, when: 'any', you: {} }], '2026-11-28', 9), '2026-11-28')
  assert.equal(L.startDay([night], '2026-11-28', 20), '2026-11-28')
  assert.equal(L.startDay([], '2026-11-28', 9), '2026-11-28')
  // A picked day stays inside the week the friend can change.
  assert.equal(L.clampDay('2026-11-25', '2026-11-22', '2026-11-28'), '2026-11-25')
  assert.equal(L.clampDay('2026-11-20', '2026-11-22', '2026-11-28'), '2026-11-22')
  assert.equal(L.clampDay('2026-11-29', '2026-11-22', '2026-11-28'), '2026-11-28')
  assert.equal(L.clampDay(null, '2026-11-22', '2026-11-28'), '2026-11-28')
})

test('the owner finishing a shared habit pushes each friend once, only to push services, never following a redirect', async () => {
  const f = fresh()
  try {
    const { createHabitShareRoutes } = await import('./share-http.ts')
    const s = createHabitShares({ file: f.file })
    const { person } = await s.share({ habitId: 'no-hangs', name: 'Alex' })
    await s.subscribe({ personId: person.id, subscription: { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'BEl6', auth: 'k1' } } })
    // One written before the host list: skipped at send time.
    const raw = JSON.parse(readFileSync(f.file, 'utf8'))
    raw.subscriptions[person.id].push({ id: 'old', endpoint: 'https://10.0.0.5/x', keys: { p256dh: 'a', auth: 'b' }, createdAt: '' })
    writeFileSync(f.file, JSON.stringify(raw))
    const sent = []
    const routes = createHabitShareRoutes({
      shares: s,
      readHabits: async () => ({ habits: [], entries: {} }),
      today: () => '2026-11-28',
      ownerName: () => 'Sam',
      vapid: { publicKey: 'p', privateKey: 'k', subject: 'mailto:x@example.com' },
      sendPush: async (args) => { sent.push(args); return { ok: true, gone: false, status: 201 } },
      pushPayload: (p) => JSON.stringify(p),
      notifyOwner: () => {},
    })
    const habit = { id: 'no-hangs', name: 'No hangs', cadence: 'daily', target: 1, when: 'night' }
    await routes.ownerLogged([{ habit, day: '2026-11-27', before: 0, after: 1 }])
    await routes.ownerLogged([{ habit, day: '2026-11-27', before: 0, after: 1 }])
    await routes.ownerLogged([{ habit: { ...habit, id: 'read' }, day: '2026-11-27', before: 0, after: 1 }])
    // A day the friend can no longer mark is not news.
    await routes.ownerLogged([{ habit, day: '2026-11-01', before: 0, after: 1 }])
    assert.equal(sent.length, 1, 'once per habit-day, only for shared habits, never to a non-push host')
    assert.equal(sent[0].subscription.endpoint, 'https://web.push.apple.com/abc')
    assert.match(sent[0].payload, /Sam did No hangs/)
    assert.match(sent[0].payload, /last night/)
    assert.match(sent[0].payload, new RegExp(`/share/${person.token}`))
    // The fetch it is handed never follows a redirect.
    let init = null
    const real = globalThis.fetch
    globalThis.fetch = async (_url, i) => { init = i; return new Response(null, { status: 201 }) }
    try { await sent[0].fetchImpl('https://web.push.apple.com/abc', { method: 'POST' }) } finally { globalThis.fetch = real }
    assert.equal(init.redirect, 'manual')
  } finally { f.done() }
})
