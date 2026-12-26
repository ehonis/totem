// node --test chat/thread-pages.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createThreadStore, threadSummary, threadWindow, lastOwnerAt, SUMMARY_TEXT } from './store.ts'

const tmp = () => mkdtemp(join(tmpdir(), 'totem-pages-'))
const msgs = (turns) => Array.from({ length: turns }, (_, i) => [
  { id: `u${i}`, role: 'user', content: `question ${i}` },
  { id: `a${i}`, role: 'assistant', content: `answer ${i}`, status: 'done' },
]).flat()

test('the latest window holds the last N turns, and earlier pages walk back to the start', () => {
  const all = msgs(25)
  const first = threadWindow(all, { turns: 10 })
  assert.deepEqual(first.messages.map((m) => m.id).slice(0, 2), ['u15', 'a15'])
  assert.equal(first.messages.length, 20)
  assert.equal(first.hasMore, true)
  assert.equal(first.before, 'u15')
  const second = threadWindow(all, { turns: 10, before: first.before })
  assert.equal(second.messages[0].id, 'u5')
  assert.equal(second.messages.at(-1).id, 'a14')
  const third = threadWindow(all, { turns: 10, before: second.before })
  assert.equal(third.messages[0].id, 'u0')
  assert.equal(third.hasMore, false)
  assert.equal(third.before, null)
  assert.equal([...third.messages, ...second.messages, ...first.messages].length, all.length)
})

test('a window is capped by messages and bytes but never empty', () => {
  const totem = Array.from({ length: 200 }, (_, i) => ({ id: `r${i}`, role: 'assistant', content: 'run' }))
  const w = threadWindow(totem, { maxMessages: 30 })
  assert.equal(w.messages.length, 30)
  assert.equal(w.before, 'r170')
  const huge = [{ id: 'u', role: 'user', content: 'x' }, { id: 'big', role: 'assistant', content: 'y'.repeat(5000) }]
  const one = threadWindow(huge, { maxBytes: 100 })
  assert.deepEqual(one.messages.map((m) => m.id), ['big'])
  assert.equal(one.hasMore, true)
  assert.deepEqual(threadWindow([], {}).messages, [])
  assert.deepEqual(threadWindow(huge, { before: 'missing' }), { messages: [], hasMore: false, before: null })
})

test('a summary keeps the last turn, cut, and only what waits on the owner', () => {
  const t = {
    id: 't', title: 'x', updatedAt: 5,
    messages: [
      ...msgs(3),
      { id: 'u9', role: 'user', content: 'last' },
      { id: 'a9', role: 'assistant', content: 'z'.repeat(SUMMARY_TEXT + 50), parts: [
        { type: 'tool', id: 'p1', status: 'done' },
        { type: 'approval', id: 'p2', status: 'pending' },
        { type: 'questions', id: 'p3', status: 'answered' },
      ] },
    ],
  }
  const s = threadSummary(t)
  assert.equal(s.summary, true)
  assert.equal(s.messageCount, 8)
  assert.deepEqual(s.messages.map((m) => m.id), ['u9', 'a9'])
  assert.equal(s.messages[1].content.length, SUMMARY_TEXT + 1)
  assert.deepEqual(s.messages[1].parts.map((p) => p.id), ['p2'])
  assert.equal(s.firstUserText, 'question 0')
  assert.equal(s.title, 'x')
  assert.equal(t.messages.length, 8, 'the thread itself is untouched')
})

test('a summary says when the owner last wrote, even when its preview is cut past that message', () => {
  const messages = [
    { id: 'u1', role: 'user', content: 'first', createdAt: 10 },
    { id: 'u2', role: 'user', content: 'again', createdAt: 20 },
    { id: 'a1', role: 'assistant', content: 'one', createdAt: 21 },
    { id: 'a2', role: 'assistant', content: 'two', createdAt: 22 },
    { id: 'a3', role: 'assistant', content: 'three', createdAt: 23 },
    { id: 'c', role: 'user', content: '/compact', command: 'compact', createdAt: 30 },
  ]
  const s = threadSummary({ id: 't', messages })
  assert.equal(s.lastOwnerAt, 20)
  assert.equal(lastOwnerAt([]), 0)
})

test('a card still waiting from an earlier turn stays in the summary, as a stub', () => {
  const t = {
    id: 't', updatedAt: 1,
    messages: [
      { id: 'u0', role: 'user', content: 'draft an email' },
      { id: 'a0', role: 'assistant', content: 'Here it is', parts: [{ type: 'inbox', id: 'card', status: 'pending' }, { type: 'tool', id: 'x', status: 'done' }] },
      { id: 'u1', role: 'user', content: 'change the subject' },
      { id: 'a1', role: 'assistant', content: 'Changed' },
    ],
  }
  const s = threadSummary(t)
  assert.deepEqual(s.messages.map((m) => m.id), ['a0', 'u1', 'a1'])
  assert.equal(s.messages[0].content, '')
  assert.deepEqual(s.messages[0].parts.map((p) => p.id), ['card'])
})

test('summaries are cached by file and follow every write and delete', async () => {
  const dir = await tmp()
  const store = createThreadStore({ dir })
  await store.update('a', (t) => { t.messages.push(...msgs(2)) }, { create: {} })
  await store.update('b', (t) => { t.messages.push(...msgs(1)) }, { create: {} })
  let list = await store.summaries()
  assert.deepEqual(list.map((t) => t.id).sort(), ['a', 'b'])
  const cachedA = list.find((t) => t.id === 'a')
  assert.equal((await store.summaries()).find((t) => t.id === 'a'), cachedA, 'unchanged file, same summary')
  await store.update('a', (t) => { t.messages.push({ id: 'new', role: 'user', content: 'again' }); t.updatedAt = Date.now() + 1000 })
  list = await store.summaries()
  assert.equal(list[0].id, 'a')
  assert.equal(list[0].messages.at(-1).id, 'new')
  assert.equal(list[0].messageCount, 5)
  // A file changed behind the store's back (another process) is read again too.
  await writeFile(join(dir, 'b.json'), JSON.stringify({ id: 'b', title: 'outside', messages: [], updatedAt: 1 }))
  assert.equal((await store.summaries()).find((t) => t.id === 'b').title, 'outside')
  await store.remove('b')
  assert.deepEqual((await store.summaries()).map((t) => t.id), ['a'])
  await rm(dir, { recursive: true, force: true })
})

test('a chat whose file does not read is listed as unreadable, not left out', async () => {
  const dir = await tmp()
  const store = createThreadStore({ dir })
  await store.update('a', (t) => { t.messages.push(...msgs(2)) }, { create: {} })
  await writeFile(join(dir, 'broken.json'), '{"id": "broken", "messages": [')
  await writeFile(join(dir, 'other.json'), JSON.stringify({ id: 'not-other', messages: [] }))
  const list = await store.summaries()
  assert.deepEqual(list.map((t) => t.id).sort(), ['a', 'broken', 'other'])
  for (const id of ['broken', 'other']) {
    const t = list.find((x) => x.id === id)
    assert.equal(t.unreadable, true)
    assert.deepEqual(t.messages, [])
  }
  assert.equal(list.find((t) => t.id === 'a').unreadable, undefined)
  await rm(dir, { recursive: true, force: true })
})

test('a chats folder that cannot be read fails the list; one not made yet is no chats', async () => {
  const dir = await tmp()
  assert.deepEqual(await createThreadStore({ dir: join(dir, 'never-made') }).summaries(), [])
  await writeFile(join(dir, 'a-file'), 'not a folder')
  await assert.rejects(createThreadStore({ dir: join(dir, 'a-file') }).summaries(), /ENOTDIR/)
  await rm(dir, { recursive: true, force: true })
})

test('a chat whose file cannot be read is never written over, and only deleting it removes it', async () => {
  const dir = await tmp()
  const store = createThreadStore({ dir })
  await store.update('good', (t) => { t.messages.push(...msgs(1)) }, { create: {} })
  const damaged = '{"id": "broken", "messages": [{"role": "user", "content": "keep me'
  await writeFile(join(dir, 'broken.json'), damaged)
  await assert.rejects(store.get('broken'), { code: 'CHAT_UNREADABLE' })
  await assert.rejects(store.put('broken', { title: 'New', messages: [] }), { code: 'CHAT_UNREADABLE' })
  await assert.rejects(store.update('broken', (t) => { t.title = 'New' }, { create: {} }), { code: 'CHAT_UNREADABLE' })
  assert.equal(await readFile(join(dir, 'broken.json'), 'utf8'), damaged)
  assert.deepEqual((await store.list()).map((t) => t.id), ['good'])
  await assert.rejects(store.list({ every: true }), { code: 'CHAT_UNREADABLE' })
  await store.remove('broken')
  assert.deepEqual((await store.list({ every: true })).map((t) => t.id), ['good'])
  await rm(dir, { recursive: true, force: true })
})

test('a file holding another chat, or messages of the wrong shape, is unreadable; listing every chat deletes none', async () => {
  const dir = await tmp()
  const deleted: string[] = []
  const store = createThreadStore({ dir, onDelete: async (t) => { deleted.push(t.id) } })
  await store.update('good', (t) => { t.messages.push(...msgs(1)) }, { create: {} })
  const long = Date.now() - 10 * 86_400_000
  // An expired temporary chat's record, saved under a name that is not its id.
  const stray = { id: 'good', kind: 'temporary', messages: msgs(1), createdAt: long, updatedAt: long, expiresAt: long }
  await writeFile(join(dir, 'copy.json'), JSON.stringify(stray))
  await assert.rejects(store.get('copy'), { code: 'CHAT_UNREADABLE' })
  assert.deepEqual((await store.list()).map((t) => t.id), ['good'])
  assert.deepEqual(deleted, [])
  await rm(join(dir, 'copy.json'))
  // Every list that may name an upload.
  const file = { 0: { id: 'aaaaaaaaaa' } }
  for (const damage of [
    { messages: { 0: msgs(1)[0] } },
    { messages: [{ ...msgs(1)[0], attachments: file }] },
    { messages: [{ ...msgs(1)[0], parts: file }] },
    { messages: [{ role: 'assistant', parts: [{ type: 'tool', images: file }] }] },
    { messages: [{ role: 'assistant', parts: [{ type: 'steer', attachments: file }] }] },
    { messages: [{ role: 'assistant', parts: [{ type: 'questions', attachments: { q1: file } }] }] },
    { messages: [], queue: file },
    { messages: [], queue: [{ id: 'q1', attachments: file }] },
  ]) {
    await writeFile(join(dir, 'shape.json'), JSON.stringify({ id: 'shape', createdAt: 1, updatedAt: 1, ...damage }))
    await assert.rejects(store.get('shape'), { code: 'CHAT_UNREADABLE' }, JSON.stringify(damage))
    await assert.rejects(store.list({ every: true }), { code: 'CHAT_UNREADABLE' })
  }
  await rm(join(dir, 'shape.json'))
  await writeFile(join(dir, 'old.json'), JSON.stringify({ ...stray, id: 'old' }))
  assert.deepEqual((await store.list({ every: true })).map((t) => t.id).sort(), ['good', 'old'])
  assert.deepEqual(deleted, [])
  assert.deepEqual((await store.list()).map((t) => t.id), ['good'])
  assert.deepEqual(deleted, ['old'])
  // What a filesystem that ignores case (macOS) shows for another spelling of the Voice chat.
  await writeFile(join(dir, 'VOICE.json'), JSON.stringify({ id: 'voice', kind: 'voice', messages: [] }))
  await assert.rejects(store.put('VOICE', { title: 'x' }), { status: 403 })
  await rm(dir, { recursive: true, force: true })
})

test('page reads one window with the chat around it', async () => {
  const dir = await tmp()
  const store = createThreadStore({ dir })
  await store.update('p', (t) => { t.messages.push(...msgs(12)); t.title = 'Paged' }, { create: {} })
  const p = await store.page('p', { turns: 10 })
  assert.equal(p.title, 'Paged')
  assert.equal(p.messageCount, 24)
  assert.equal(p.messages.length, 20)
  assert.deepEqual(p.history, { hasMore: true, before: 'u2' })
  const older = await store.page('p', { turns: 10, before: p.history.before })
  assert.deepEqual(older.messages.map((m) => m.id), ['u0', 'a0', 'u1', 'a1'])
  assert.deepEqual(older.history, { hasMore: false, before: null })
  assert.equal(await store.page('nope'), null)
  await rm(dir, { recursive: true, force: true })
})
