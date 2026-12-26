// Run with: node --test analytics/rollup.test.ts
//
// The reply rollup: what it keeps of a chat, that it never shrinks, and that building it
// leaves the bridge's own thread free.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createThreadStore } from '../chat/store.ts'
import { createAnalytics } from './index.ts'
import { parseRange } from './range.ts'
import { chatRows, openRollup } from './rollup.ts'
import type { Files } from './sources.ts'

const T0 = Date.parse('2026-06-10T16:00:00Z')
let dir = ''
before(() => { dir = mkdtempSync(join(tmpdir(), 'totem-rollup-')) })
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

const folder = (name: string) => { const path = join(dir, name); mkdirSync(join(path, 'threads'), { recursive: true }); return path }
const filesIn = (root: string): Files => ({ threads: join(root, 'threads'), rollup: join(root, 'rollup.db') } as any)
const reply = (id: string, at: number, costUsd: number, more: Record<string, any> = {}) => ({ id, role: 'assistant', createdAt: at, provider: 'claude', status: 'done', parts: [], stats: { costUsd, output: 5 }, ...more })
const costs = (rollup: any) => rollup.replies().map((r: any) => [r.id, r.stats.costUsd])

test('a chat saved again changes only what changed, and rows outlive their messages and their chat', () => {
  const root = folder('keeps')
  const rollup = openRollup(join(root, 'rollup.db'))
  const save = (messages: any[], more = {}) => rollup.save(chatRows({ id: 'c', messages, ...more }))
  save([{ id: 'u', role: 'user', createdAt: T0 }, reply('a', T0, 1), reply('b', T0 + 1, 3)])
  save([{ id: 'u', role: 'user', createdAt: T0 }, reply('a', T0, 1), reply('b', T0 + 1, 3)])
  assert.deepEqual(costs(rollup), [['a', 1], ['b', 2]])
  assert.equal(rollup.prompts().length, 1)
  // The oldest messages pruned: the one left is still measured from the one before it.
  save([reply('b', T0 + 1, 3.5), reply('d', T0 + 2, 4)], { projectId: 'p' })
  assert.deepEqual(costs(rollup), [['a', 1], ['b', 2.5], ['d', 0.5]])
  assert.equal(rollup.replies()[0].project, 'p', 'a moved chat takes its replies along')
  // One day of a chat still knows where its session stood the day before.
  assert.deepEqual(rollup.replies(T0 + 2, T0 + 2).map((r: any) => r.stats.costUsd), [0.5])
  rollup.close()
})

test('nothing that says what a chat was about is kept, and a reply still streaming is not counted', () => {
  const root = folder('private')
  const file = join(root, 'rollup.db')
  const rollup = openRollup(file)
  rollup.save(chatRows({
    id: 'c', title: 'secret-title', messages: [
      { id: 'u', role: 'user', createdAt: T0, parts: [{ type: 'text', text: 'secret-ask' }] },
      reply('a', T0, 1, { parts: [{ type: 'text', text: 'secret-answer' }, { type: 'tool', server: 'gmail', name: 'secret-tool', input: { q: 'secret-input' } }] }),
      reply('b', T0, 1, { status: 'streaming' }),
    ],
  }))
  assert.deepEqual(rollup.replies().map((r: any) => r.id), ['a'])
  rollup.close()
  assert.doesNotMatch(readFileSync(file, 'latin1'), /secret-/)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
})

test('messages the owner did not write are not his', () => {
  const user = (id: string, more: Record<string, any> = {}, at = T0) => ({ id, role: 'user', createdAt: at, ...more })
  const prompts = (thread: any) => chatRows({ id: 'c', ...thread }).prompts.map((p) => p.id)
  assert.deepEqual(prompts({ messages: [user('a'), user('b', { command: 'compact' }), user('c', { wake: {} }), user('d', { inbox: {} })] }), ['a'])
  assert.deepEqual(prompts({ kind: 'voice', messages: [user('a')] }), [])
  // A chat an agent opened: its first message and the request beside it are the agent's, the next his.
  const opened = [reply('x', T0, 0), user('a', {}, T0 + 5), reply('y', T0 + 9, 0), user('b', {}, T0 + 60_000)]
  assert.deepEqual(prompts({ sourceKey: 'ticket-1', messages: opened }), ['b'])
  assert.deepEqual(prompts({ messages: opened }), ['a', 'b'])
})

test('a file that is not read again unless it changed, and one that does not parse leaves the rest counted', () => {
  const root = folder('files')
  const threads = join(root, 'threads')
  const rollup = openRollup(join(root, 'rollup.db'))
  writeFileSync(join(threads, 'good.json'), JSON.stringify({ id: 'good', messages: [reply('a', T0, 1)] }))
  writeFileSync(join(threads, 'half.json'), '{"id":"half","messages":[')
  writeFileSync(join(threads, 'other.json'), JSON.stringify({ id: 'someone-else', messages: [reply('a', T0, 1)] }))
  assert.deepEqual(rollup.chats(threads).sort().map((c) => rollup.readChat(threads, c)), [true, false, false])
  assert.equal(rollup.readChat(threads, 'good'), false)
  writeFileSync(join(threads, 'good.json'), JSON.stringify({ id: 'good', messages: [reply('a', T0, 1), reply('b', T0, 2)] }))
  assert.equal(rollup.readChat(threads, 'good'), true)
  assert.equal(rollup.replies().length, 2)
  assert.deepEqual(rollup.chats(join(root, 'nowhere')), [])
  rollup.close()
})

test('a rollup SQLite cannot read is set aside and built again', () => {
  const root = folder('damaged')
  const file = join(root, 'rollup.db')
  writeFileSync(file, 'this is not a database, and it is long enough to be read as a broken header')
  const said: string[] = []
  const rollup = openRollup(file, (line) => said.push(line))
  rollup.save(chatRows({ id: 'c', messages: [reply('a', T0, 1)] }))
  assert.equal(rollup.replies().length, 1)
  rollup.close()
  assert.match(said.join(), /building a new one/)
  assert.ok(readdirSync(root).some((n) => n.startsWith('rollup.db.corrupt-')))
})

test('a chat is counted as it is saved and stays counted once it is deleted', async () => {
  const root = folder('live')
  const files = filesIn(root)
  const said: string[] = []
  const analytics = createAnalytics({ files, tz: 'UTC', log: (line) => said.push(line), settleMs: 20 })
  const store = createThreadStore({ dir: files.threads, onSave: analytics.chatSaved, onDelete: async (thread) => analytics.chatDeleted(thread) })
  const total = async () => {
    const report = await analytics.report('cost', parseRange({ from: '2026-06-10', to: '2026-06-10' }, { now: T0 + 3_600_000, tz: 'UTC' }))
    return report.series[0].total
  }
  try {
    await store.put('c', { id: 'c', messages: [reply('a', T0, 1)] })
    // Read by the save, not by a request: the file is gone before anyone asks.
    const rows = () => { const r = openRollup(files.rollup); try { return r.replies().length } finally { r.close() } }
    for (const end = Date.now() + 10_000; Date.now() < end && !rows(); await new Promise((r) => setTimeout(r, 20)));
    assert.equal(rows(), 1)
    await store.update('c', (thread: any) => { thread.messages.push(reply('b', T0 + 1, 1.5)); return thread })
    await store.remove('c')
    assert.equal(await total(), 1.5)
    assert.deepEqual(said, [])
  } finally { await analytics.close() }
})

test('a cold build of many chats leaves the bridge\'s own thread free', async () => {
  const root = folder('cold')
  const files = filesIn(root)
  const long = 'x'.repeat(150_000)
  for (let c = 0; c < 200; c += 1) {
    writeFileSync(join(files.threads, `c${c}.json`), JSON.stringify({ id: `c${c}`, messages: [{ id: 'u', role: 'user', createdAt: T0, parts: [{ type: 'text', text: long }] }, reply('a', T0, 1)] }))
  }
  const analytics = createAnalytics({ files, tz: 'UTC' })
  try {
    const range = parseRange({ from: '2026-06-10', to: '2026-06-10' }, { now: T0 + 3_600_000, tz: 'UTC' })
    const before = performance.eventLoopUtilization()
    const report = await analytics.report('ai-usage', range)
    const { active, idle } = performance.eventLoopUtilization(before)
    assert.equal(report.series[0].total, 200)
    assert.ok(active < (active + idle) / 2, `the main thread worked ${active} of ${active + idle} ms`)
    // Files gone, nothing re-read: a request is answered from the rollup alone.
    for (const name of readdirSync(files.threads)) unlinkSync(join(files.threads, name))
    assert.equal((await analytics.report('ai-usage', range)).series[0].total, 200)
  } finally { await analytics.close() }
})
