// Run with: node --test dates/calendar-bridge.test.ts
//
// Timed calendar events against a real bridge.ts on a UTC server whose owner is in New
// York: made by an agent, accepted from the inbox, and edited. Google is a fake fetch
// loaded into the bridge, which writes down what it was sent and refuses every other host.
//
// The bridge runs from a shadow checkout with its own data/ and HOME, no scheduler, on its
// own port, and is stopped at the end.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { removeTree, setupToken, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'

const SECRET = 'calendar-bridge-test-secret'
const B: any = {}

const FAKE_GOOGLE = `import { appendFileSync } from 'node:fs'
const real = globalThis.fetch
const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, init) => {
  const at = new URL(String(url?.url || url))
  if (['127.0.0.1', 'localhost'].includes(at.hostname)) return real(url, init)
  if (at.host === 'oauth2.googleapis.com') return json({ access_token: 'fake', expires_in: 3600 })
  if (at.host !== 'www.googleapis.com' || !at.pathname.startsWith('/calendar/v3/calendars/primary/events')) throw new Error('no network in this test: ' + at.host)
  const body = JSON.parse(init.body)
  appendFileSync(process.env.FAKE_GOOGLE_SENT, JSON.stringify({ method: init.method, body }) + '\\n')
  return json({ id: 'made1', ...body })
}
`

const sent = () => JSON.parse(readFileSync(B.sent, 'utf8').trim().split('\n').at(-1))

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }) {
  const r = await fetch(`${B.base}${path}`, { method, headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body: body && JSON.stringify(body) })
  const text = await r.text()
  assert.equal(r.status, 200, text)
  return { json: JSON.parse(text), headers: r.headers }
}
async function create(when: string) {
  const { json } = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'totem_create_event', arguments: { title: 'Dentist', when } } })
  assert.ok(!json.error && !json.result.isError, JSON.stringify(json))
  const { method, body } = sent()
  assert.equal(method, 'POST')
  return [body.start.dateTime, body.end.dateTime]
}
async function edit(start: string, end: string) {
  await call('PATCH', '/api/calendar/event', { id: 'normal:made1', title: 'Dentist', start, end, allDay: false })
  const { method, body } = sent()
  assert.equal(method, 'PATCH')
  return [body.start.dateTime, body.end.dateTime]
}

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-calendar-')))
  B.root = root
  shadowCheckout(root)
  const home = join(root, 'user-home')
  mkdirSync(join(home, '.config', 'google-calendar-mcp'), { recursive: true })
  mkdirSync(join(root, 'data', 'brain'), { recursive: true })
  writeFileSync(join(home, '.config', 'google-calendar-mcp', 'tokens.json'), JSON.stringify({ normal: { refresh_token: 'fake' } }))
  writeFileSync(join(home, 'client.json'), JSON.stringify({ installed: { client_id: 'fake', client_secret: 'fake' } }))
  writeFileSync(join(home, 'google.mjs'), FAKE_GOOGLE)
  writeFileSync(join(root, 'data', 'brain', 'inbox.md'), '- [ ] P1 | calendar | Dentist | when: 2026-07-10 14:30 | src: a meeting\n- [ ] P2 | calendar | Lunch | when: 2026-07-10 02:30 PM | src: a meeting\n')
  B.sent = join(home, 'sent.jsonl')
  Object.assign(B, await startBridge(root, {
    HOME: home, TZ: 'UTC', MORNING_BRIEFING_TZ: 'America/New_York', BRIDGE_SECRET: SECRET, AGENT_CWD: root, BROWSER_ENABLED: 'false',
    GOOGLE_OAUTH_CREDENTIALS: join(home, 'client.json'), FAKE_GOOGLE_SENT: B.sent, NODE_OPTIONS: `--import ${pathToFileURL(join(home, 'google.mjs'))}`,
  }))
})
after(async () => {
  await B.stop?.()
  if (B.root) await removeTree(B.root)
})

test('an event made with a time of day lands on the owner\'s clock, an hour long', async () => {
  assert.deepEqual(await create('2026-07-10 14:30'), ['2026-07-10T18:30:00.000Z', '2026-07-10T19:30:00.000Z'])
  assert.deepEqual(await create('2026-01-10T14:30:00'), ['2026-01-10T19:30:00.000Z', '2026-01-10T20:30:00.000Z'])
})

test('either side of a clock change, and in the hour it skips', async () => {
  // 2026-03-08 goes from 1:59 EST to 3:00 EDT; 2026-11-01 from 1:59 EDT back to 1:00 EST.
  assert.equal((await create('2026-03-08 01:30'))[0], '2026-03-08T06:30:00.000Z')
  assert.equal((await create('2026-03-08 03:30'))[0], '2026-03-08T07:30:00.000Z')
  assert.equal((await create('2026-03-08 02:30'))[0], '2026-03-08T07:30:00.000Z')
  assert.equal((await create('2026-11-01 00:30'))[0], '2026-11-01T04:30:00.000Z')
  assert.equal((await create('2026-11-01 03:30'))[0], '2026-11-01T08:30:00.000Z')
})

test('a time that names its zone keeps it', async () => {
  for (const [when, at] of [
    ['2026-07-10T14:30:00Z', '14:30'], ['2026-07-10T14:30z', '14:30'], ['2026-07-10T14:30-07:00', '21:30'],
    ['2026-07-10 14:30:00-0700', '21:30'], ['2026-07-10 14:30+02:00', '12:30'],
  ]) assert.equal((await create(when))[0], `2026-07-10T${at}:00.000Z`, when)
})

test('a time that is not plain is refused, never guessed', async () => {
  const before = readFileSync(B.sent, 'utf8')
  for (const when of ['2026-07-10 02:30 PM', '2026-07-10 14:30 PT', '2026-07-10 09:00-10:00', '2026-02-31 10:00', '2026-13-01', '2026-07-10 24:00', 'July 10, 2026 2:30 PM']) {
    await assert.rejects(create(when), /couldn't read a date/, when)
  }
  for (const start of ['2026-13-01T10:00', '2026-07-10 02:30 PM', '2026-07-10']) {
    await assert.rejects(edit(start, '2026-07-10T15:30'), /couldn't read a time/, start)
  }
  assert.equal(readFileSync(B.sent, 'utf8'), before, 'nothing reached Google')
})

test('accepting a proposal with a time of day makes the event; one it cannot read stays open', async () => {
  const token = await setupToken(B.output)
  const { headers } = await call('POST', '/api/auth/setup', { token, password: 'correct horse battery staple' }, {})
  const session = { cookie: headers.get('set-cookie')!.split(';')[0] }
  const { json } = await call('GET', '/api/inbox', undefined, session)
  const accept = (id: string) => call('POST', '/api/inbox/resolve', { id, action: 'accept', digest: json.items.find((i: any) => i.id === id).digest }, session)
  await accept('P1')
  assert.deepEqual([sent().body.summary, sent().body.start.dateTime], ['Dentist', '2026-07-10T18:30:00.000Z'])
  await assert.rejects(accept('P2'), /couldn't read a date/)
  assert.equal(sent().body.summary, 'Dentist')
  const inbox = readFileSync(join(B.root, 'data', 'brain', 'inbox.md'), 'utf8')
  assert.match(inbox, /^- \[x\] P1 .*confirmed/m)
  assert.match(inbox, /^- \[ \] P2 /m)
})

test('an edit with exact times keeps them; one with no zone (an agent, an older app) is the owner\'s clock', async () => {
  assert.deepEqual(await edit('2026-11-01T01:30:00-05:00', '2026-11-01T07:30:00.000Z'), ['2026-11-01T06:30:00.000Z', '2026-11-01T07:30:00.000Z'])
  assert.deepEqual(await edit('2026-07-10T14:30', '2026-07-10T15:30'), ['2026-07-10T18:30:00.000Z', '2026-07-10T19:30:00.000Z'])
  assert.deepEqual(await edit('2026-07-10T14:30:01.001', '2026-07-10T14:30:55.5'), ['2026-07-10T18:30:01.001Z', '2026-07-10T18:30:55.500Z'])
})
