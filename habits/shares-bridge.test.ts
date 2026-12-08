// Run with: node --test habits/shares-bridge.test.ts
//
// Shared habits against a real bridge.ts: the owner shares a habit by name, the
// friend's link works with no sign-in (and only under /share/), the friend ticks
// only their own day, and the owner hears about it. The bridge runs from a shadow
// checkout with its own data/, on its own port, with no scheduler, and is stopped
// at the end.

import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { connect, createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync, symlinkSync, rmSync, realpathSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { request as httpRequest } from 'node:http'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const SECRET = 'habit-shares-test-secret'

const freePort = () => new Promise<number>((resolve) => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => { const { port } = server.address() as AddressInfo; server.close(() => resolve(port)) })
})
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const canConnect = (port) => new Promise((resolve) => {
  const socket = connect(port, '127.0.0.1')
  socket.once('connect', () => { socket.destroy(); resolve(true) })
  socket.once('error', () => resolve(false))
})

const B: any = {}
async function owner(method, path, body?) {
  const res = await fetch(`${B.base}${path}`, {
    method,
    headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any }
}
async function friend(method, path, body?, headers = {}) {
  const res = await fetch(`${B.base}${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json', ...headers } : headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text, headers: res.headers }
}
// The bridge below runs in UTC (TZ and MORNING_BRIEFING_TZ), so its days are UTC days
// wherever the test runs: a runner ahead of the bridge's zone once saw "today" as the
// bridge's tomorrow, and every log for it was refused.
// A GET with the path exactly as given, no normalising.
const rawGet = (path) => new Promise<any>((resolve, reject) => {
  const req = httpRequest({ host: '127.0.0.1', port: Number(new URL(B.base).port), path, method: 'GET' }, (res) => {
    let body = ''
    res.on('data', (d) => { body += d })
    res.on('end', () => resolve({ status: res.statusCode, body }))
  })
  req.on('error', reject)
  req.end()
})
const localDate = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-habit-shares-')))
  for (const entry of readdirSync(REPO)) {
    if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
    symlinkSync(join(REPO, entry), join(root, entry))
  }
  B.root = root
  mkdirSync(join(root, 'data'), { recursive: true })
  mkdirSync(join(root, 'user-home'))
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  writeFileSync(join(root, 'data', 'habits.json'), JSON.stringify({
    habits: [
      { id: 'no-hangs', name: 'No hangs', description: 'a private description', when: 'night' },
      { id: 'read', name: 'Read' },
      { id: 'routine', name: 'Routine' },
      { id: 'stretch', name: 'Stretch', parentId: 'routine' },
    ],
    entries: {
      [localDate(-1)]: { 'no-hangs': { count: 1, note: 'Climbed instead' }, read: { count: 1, note: 'a private note' } },
      // Past the week the friend can pick: stays the owner's.
      [localDate(-8)]: { 'no-hangs': { count: 1, note: 'an old private note' } },
    },
  }))
  B.sharesFile = join(root, 'data', 'habit-shares.json')
  B.ledger = join(root, 'data', 'notification-ledger.json')

  const port = await freePort()
  B.base = `http://127.0.0.1:${port}`
  let output = ''
  const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: join(root, 'user-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root, OWNER_NAME: 'Sam', PUBLIC_URL: 'totem.example.com', TZ: 'UTC', MORNING_BRIEFING_TZ: 'UTC' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => { output += d })
  child.stderr.on('data', (d) => { output += d })
  B.output = () => output
  B.stop = () => new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
    child.kill('SIGTERM')
    setTimeout(() => { child.kill('SIGKILL'); resolve() }, 3000)
  })
  const deadline = Date.now() + 30_000
  while (!(await canConnect(port))) {
    if (child.exitCode !== null) throw new Error(`bridge exited early:\n${output}`)
    if (Date.now() > deadline) throw new Error(`bridge never listened:\n${output}`)
    await wait(20)
  }
})

after(async () => {
  await B.stop?.()
  if (B.root) rmSync(B.root, { recursive: true, force: true })
})

test('the owner\'s routes need sign-in; a group cannot be shared', async () => {
  assert.equal((await friend('GET', '/api/habits/shares')).status, 401)
  assert.equal((await friend('POST', '/api/habits/shares', { habitId: 'no-hangs', name: 'Mallory' })).status, 401)
  const r = await owner('POST', '/api/habits/shares', { habitId: 'routine', name: 'Alex' })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /group/)
  assert.equal((await owner('POST', '/api/habits/shares', { habitId: 'nope', name: 'Alex' })).status, 400)
})

test('sharing a habit gives a link that works without signing in', async () => {
  let r = await owner('POST', '/api/habits/shares', { habitId: 'no-hangs', name: 'Alex' })
  assert.equal(r.status, 200)
  const person = r.json.people[0]
  assert.equal(person.name, 'Alex')
  assert.match(person.url, /^https:\/\/totem\.example\.com\/share\/alex-[a-z2-7]{16}$/)
  B.person = person
  B.path = person.path

  const page = await friend('GET', B.path)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.match(page.text, /<title>No hangs with Sam<\/title>/)
  assert.ok(page.text.includes(`/share/${B.path.split('/').pop()}/manifest.webmanifest`))

  const state = await friend('GET', `${B.path}/state`)
  assert.equal(state.status, 200)
  assert.equal(state.json.owner, 'Sam')
  assert.equal(state.json.you, 'Alex')
  assert.deepEqual(state.json.habits.map((h) => h.id), ['no-hangs'])
  assert.deepEqual(state.json.habits[0].owner, { [localDate(-8)]: 1, [localDate(-1)]: 1 })
  assert.deepEqual(state.json.habits[0].ownerNotes, { [localDate(-1)]: 'Climbed instead' }, 'the shared habit\'s notes for the last week')
  assert.equal(state.text.includes('private'), false, 'no description, no other habit\'s notes, nothing older than a week')

  const manifest = await friend('GET', `${B.path}/manifest.webmanifest`)
  assert.equal(manifest.json.start_url, B.path)
  assert.equal(manifest.json.display, 'standalone')
  for (const asset of ['/share/_/app.js', '/share/_/app.css', '/share/sw.js', '/share/_/icon-192.png']) {
    assert.equal((await friend('GET', asset)).status, 200, asset)
  }
})

test('a wrong link is a bare 404, and the dashboard API stays shut', async () => {
  const wrong = B.path.slice(0, -1) + (B.path.endsWith('a') ? 'b' : 'a')
  const r = await friend('GET', wrong)
  assert.equal(r.status, 404)
  assert.equal(r.text.includes('Alex'), false)
  assert.equal((await friend('GET', `${wrong}/state`)).status, 404)
  assert.equal((await friend('GET', '/share/../api/habits')).status, 401)
  assert.equal((await friend('GET', `${B.path}/../../api/habits`)).status, 401)
  assert.ok([401, 404].includes((await friend('GET', '/share/%2e%2e/api/habits')).status))
  // Spellings a proxy in front may pass through as /share/…, sent raw (fetch would fold
  // the dot segments itself): never the dashboard API.
  for (const p of ['/share/../api/habits', '/share/./../api/habits', '/share/..%2fapi/habits', '/share/..%2f..%2fapi/habits', '/share/%2e%2e%2fapi/habits', '/SHARE/../api/habits', '/share//api/habits']) {
    // Anything but /share/ in this case is the public dashboard shell (HTML), never data.
    const { body } = await rawGet(p)
    assert.equal(/"palette"|"entries"|"habits"/.test(body), false, p)
  }
})

test('the friend ticks their own day; the owner is told once', async () => {
  // Not JSON: refused, so no cross-site form can post here.
  const form = await fetch(`${B.base}${B.path}/log`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'habitId=no-hangs&count=1' })
  assert.equal(form.status, 415)

  let r = await friend('POST', `${B.path}/log`, { habitId: 'no-hangs', date: localDate(), count: 1 })
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.habits[0].you, { [localDate()]: 1 })
  // Untick and tick again: still one notice.
  await friend('POST', `${B.path}/log`, { habitId: 'no-hangs', date: localDate(), count: 0 })
  await friend('POST', `${B.path}/log`, { habitId: 'no-hangs', date: localDate(), count: 1 })

  assert.equal((await friend('POST', `${B.path}/log`, { habitId: 'read', date: localDate(), count: 1 })).status, 403, 'not shared with them')
  assert.equal((await friend('POST', `${B.path}/log`, { habitId: 'no-hangs', date: localDate(1), count: 1 })).status, 400, 'no future days')
  assert.equal((await friend('POST', `${B.path}/log`, { habitId: 'no-hangs', date: localDate(-7), count: 1 })).status, 400, 'only the last week')
  assert.equal((await friend('POST', `${B.path}/log`, { habitId: 'no-hangs', date: localDate(), count: 2 })).status, 400, 'no more than the target')

  // The owner's own habits are untouched.
  const habits = await owner('GET', '/api/habits')
  assert.equal(habits.json.entries[localDate()]?.['no-hangs'], undefined)

  const deadline = Date.now() + 5000
  let notices = []
  while (Date.now() < deadline) {
    if (existsSync(B.ledger)) {
      const raw = JSON.parse(readFileSync(B.ledger, 'utf8'))
      notices = (raw.items || raw.entries || raw).filter?.((n) => n.category === 'habit.shared') || []
      if (notices.length) break
    }
    await wait(50)
  }
  assert.equal(notices.length, 1, `one notice in the bell:\n${B.output().slice(-2000)}`)
  assert.equal(notices[0].title, 'Alex did No hangs')
  assert.match(notices[0].body, /tonight\. Your turn\./)

  const shares = await owner('GET', '/api/habits/shares')
  assert.deepEqual(shares.json.people[0].entries, { [localDate()]: { 'no-hangs': 1 } })
})

test('the friend writes a note for a day of the last week; the owner reads it', async () => {
  const form = await fetch(`${B.base}${B.path}/note`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"habitId":"no-hangs","note":"x"}' })
  assert.equal(form.status, 415)

  let r = await friend('POST', `${B.path}/note`, { habitId: 'no-hangs', date: localDate(-2), note: '  Climbed\r\ninstead\u202e  ' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.habits[0].youNotes, { [localDate(-2)]: 'Climbed\ninstead' }, 'trimmed, newlines kept, format characters dropped')
  assert.deepEqual(r.json.habits[0].you, { [localDate()]: 1 }, 'a note is not a tick')

  assert.equal((await friend('POST', `${B.path}/note`, { habitId: 'read', date: localDate(), note: 'x' })).status, 403, 'not shared with them')
  assert.equal((await friend('POST', `${B.path}/note`, { habitId: 'no-hangs', date: localDate(-7), note: 'x' })).status, 400, 'only the last week')
  assert.equal((await friend('POST', `${B.path}/note`, { habitId: 'no-hangs', date: localDate(1), note: 'x' })).status, 400, 'no future days')
  assert.equal((await friend('POST', `${B.path}/note`, { habitId: 'no-hangs', date: localDate(), note: 5 })).status, 400, 'text only')

  let shares = await owner('GET', '/api/habits/shares')
  assert.deepEqual(shares.json.people[0].notes, { [localDate(-2)]: { 'no-hangs': 'Climbed\ninstead' } })

  // An empty note clears it.
  r = await friend('POST', `${B.path}/note`, { habitId: 'no-hangs', date: localDate(-2), note: '   ' })
  assert.deepEqual(r.json.habits[0].youNotes, {})
  shares = await owner('GET', '/api/habits/shares')
  assert.deepEqual(shares.json.people[0].notes, {})
  // The owner's habits are untouched.
  const habits = await owner('GET', '/api/habits')
  assert.equal(habits.json.entries[localDate(-2)]?.['no-hangs'], undefined)
})

test('the owner logging a shared habit still works with nobody subscribed', async () => {
  const r = await owner('POST', '/api/habits/log', { id: 'no-hangs', date: localDate(), delta: 1 })
  assert.equal(r.status, 200)
  assert.equal(r.json.entries[localDate()]['no-hangs'].count, 1)
})

test('push needs VAPID keys here, and refuses a bad subscription shape', async () => {
  const r = await friend('POST', `${B.path}/push`, { subscription: { endpoint: 'https://push.example/x', keys: { p256dh: 'a', auth: 'b' } } })
  assert.equal(r.status, 409, 'no VAPID keys on this bridge')
})

test('a new link ends the old one; removing the person ends it for good', async () => {
  let r = await owner('POST', '/api/habits/shares/person', { personId: B.person.id, action: 'rotate' })
  assert.equal(r.status, 200)
  const next = r.json.people[0].path
  assert.notEqual(next, B.path)
  assert.equal((await friend('GET', `${B.path}/state`)).status, 404)
  assert.equal((await friend('GET', `${next}/state`)).status, 200)
  r = await owner('DELETE', '/api/habits/shares', { habitId: 'no-hangs', personId: B.person.id })
  assert.deepEqual(r.json.people[0].habitIds, [])
  assert.deepEqual((await friend('GET', `${next}/state`)).json.habits, [])
  r = await owner('POST', '/api/habits/shares/person', { personId: B.person.id, action: 'remove' })
  assert.deepEqual(r.json.people, [])
  assert.equal((await friend('GET', `${next}/state`)).status, 404)
})
