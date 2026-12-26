// Run with: node --test analytics/bridge.test.ts
//
// GET /api/analytics/<section> on a real bridge.ts, from a shadow checkout with its own data/.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addDays, todayKey } from '../dates/day-keys.ts'
import { removeTree, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'
import { createAnalyticsHandler } from './http.ts'
import { SECTIONS } from './sections/index.ts'

const SECRET = 'analytics-api-test-secret'
const TZ = 'America/Chicago'
const today = todayKey(new Date(), TZ)
const noon = Date.parse(`${addDays(today, -2)}T18:00:00Z`)
let root = ''
let chatFile = ''
let bridge: Awaited<ReturnType<typeof startBridge>>
let starting: Promise<typeof bridge> | null = null

const get = async (path: string, headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }) => {
  const res = await fetch(`${bridge.base}${path}`, { headers })
  return { status: res.status, body: await res.json() as any }
}

before(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-analytics-api-')))
  shadowCheckout(root)
  mkdirSync(join(root, 'data', 'threads'), { recursive: true })
  mkdirSync(join(root, 'user-home'))
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  chatFile = join(root, 'data', 'threads', 'chat-1.json')
  const reply = (id: string, at: number, costUsd: number) => ({ id, role: 'assistant', createdAt: at, provider: 'claude', status: 'done', parts: [{ type: 'text', text: 'ok' }], stats: { costUsd, apiMs: costUsd * 10_000, output: 100 } })
  writeFileSync(chatFile, JSON.stringify({ id: 'chat-1', title: 'A chat', createdAt: noon, updatedAt: noon, messages: [
    { id: 'u1', role: 'user', createdAt: noon, parts: [{ type: 'text', text: 'hi' }] }, reply('a1', noon + 1000, 1), reply('a2', noon + 2000, 1.5),
  ] }))
  starting = startBridge(root, { HOME: join(root, 'user-home'), BRIDGE_SECRET: SECRET, AGENT_CWD: root, MORNING_BRIEFING_TZ: TZ })
  bridge = await starting
})

after(async () => {
  await starting?.then((b) => b.stop(), () => {})
  if (root) await removeTree(root)
})

test('every section answers in the one shape, and only to someone signed in', async () => {
  const query = `from=${addDays(today, -6)}&to=${today}&compare=previous`
  for (const section of Object.keys(SECTIONS)) {
    // These two ask GitHub, which a test never does; sections.test.ts covers them.
    if (section === 'development' || section === 'shipped') continue
    const { status, body } = await get(`/api/analytics/${section}?${query}`)
    assert.equal(status, 200, `${section}: ${JSON.stringify(body)}`)
    assert.deepEqual(Object.keys(body), ['range', 'previous', 'coverage', 'dates', 'series', 'breakdowns', 'insights'], section)
    assert.deepEqual(body.range, { from: addDays(today, -6), to: today, days: 7, tz: TZ, partial: true }, section)
    assert.ok(body.series.every((s: any) => s.values.length === 7 && 'total' in s && 'previousTotal' in s), section)
  }
  assert.equal((await get(`/api/analytics/cost?${query}`, {})).status, 401)
})

test('a reversed, future or over-long range is a 400 with a reason, and an unknown section a 404', async () => {
  for (const [from, to] of [[today, addDays(today, -1)], [today, addDays(today, 1)], [addDays(today, -400), today], ['yesterday', today], ['', '']]) {
    const { status, body } = await get(`/api/analytics/cost?from=${from}&to=${to}`)
    assert.equal(status, 400, `${from}..${to}`)
    assert.ok(body.error.length > 10)
  }
  assert.equal((await get(`/api/analytics/nothing?from=${today}&to=${today}`)).status, 404)
  assert.equal((await get(`/api/analytics/constructor?from=${today}&to=${today}`)).status, 404)
})

test('the sections it has are listed, dates or not, and only to someone signed in', async () => {
  const { status, body } = await get('/api/analytics/sections')
  assert.equal(status, 200)
  assert.deepEqual(body, { sections: Object.keys(SECTIONS) })
  assert.equal((await get('/api/analytics/sections', {})).status, 401)
})

test('cost is what each reply cost, in Analytics and in the chat, and the chat\'s file is not rewritten', async () => {
  const saved = readFileSync(chatFile, 'utf8')
  const { body } = await get(`/api/analytics/cost?from=${addDays(today, -6)}&to=${today}`)
  assert.equal(body.series.find((s: any) => s.id === 'cost').total, 1.5)
  const chat = await get('/api/threads/chat-1')
  assert.deepEqual(chat.body.messages.map((m: any) => m.stats?.costUsd), [undefined, 1, 0.5])
  assert.equal(chat.body.messages[2].stats.tps, 20)
  assert.equal(readFileSync(chatFile, 'utf8'), saved)
})

test('the tools route older clients use answers as it did', async () => {
  const { status, body } = await get('/api/analytics/tools?days=30')
  assert.equal(status, 200)
  assert.deepEqual([body.dates.length, Object.keys(body)], [30, ['dates', 'all', 'automationCalls', 'expandedSince', 'tools']])
})

test('a section that fails says so without its reason, which goes to the log', async () => {
  const said: string[] = []
  const sent: any[] = []
  const handler = createAnalyticsHandler({
    analytics: { report: async () => { throw new Error('/private/path is locked') } }, tz: TZ,
    send: (_req, _res, code, body) => { sent.push([code, body]) }, log: (...args) => said.push(args.join(' ')),
  })
  await handler({ method: 'GET', url: `/api/analytics/cost?from=${today}&to=${today}` }, {}, '/api/analytics/cost')
  assert.equal(sent[0][0], 500)
  assert.doesNotMatch(JSON.stringify(sent), /private/)
  assert.match(said.join(), /cost failed .*private/)
  assert.equal(await handler({ method: 'POST', url: '/api/analytics/cost' }, {}, '/api/analytics/cost'), false)
})
