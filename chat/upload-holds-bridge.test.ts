// Run with: node --test chat/upload-holds-bridge.test.ts
//
// The hold a browser's saved drafts put on their uploads, against a real
// bridge.ts: only the owner holds, unknown uploads come back as missing, a hold
// does not keep a deleted chat's files, and the draft deleting its own file lets
// go of it first. Then what a damaged chat or project, or a long memory, must not
// lose. The bridge runs from a shadow checkout on its own port, with no scheduler.

import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree, setupToken, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'

const SECRET = 'upload-holds-bridge-test-secret'

const B: Record<string, any> = {}
const call = async (method, path, body?, headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }) => {
  const r = await fetch(`${B.base}${path}`, { method, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => ({})) as any }
}

before(async () => {
  const root = realpathSync(mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'totem-upload-holds-bridge-')))
  shadowCheckout(root)
  B.root = root
  mkdirSync(join(root, 'data'), { recursive: true })
  mkdirSync(join(root, 'user-home'))
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  Object.assign(B, await startBridge(root, { HOME: join(root, 'user-home'), BRIDGE_SECRET: SECRET, AGENT_CWD: root }))
})

after(async () => {
  await B.stop?.()
  if (B.root) await removeTree(B.root)
})

const upload = async (name) => {
  const r = await fetch(`${B.base}/api/chat/uploads?name=${name}`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'text/plain' }, body: `fictional ${name}` })
  return (await r.json() as any).id
}
const holds = () => { try { return JSON.parse(readFileSync(join(B.root, 'data', 'upload-holds.json'), 'utf8')) } catch { return {} } }
const stored = (id) => existsSync(join(B.root, 'data', 'chat-uploads', id))

test('holding needs the owner and a list of upload ids, and says which are gone', async () => {
  assert.equal((await fetch(`${B.base}/api/chat/uploads/hold`, { method: 'POST', body: '{"ids":[]}', headers: { 'content-type': 'application/json' } })).status, 401)
  assert.equal((await call('POST', '/api/chat/uploads/hold', { ids: 'abc' })).status, 400)
  const id = await upload('a.txt')
  const r = await call('POST', '/api/chat/uploads/hold', { ids: [id, 'missing00001', '../../etc/passwd'] })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { held: [id], missing: ['missing00001'] })
  assert.deepEqual(Object.keys(holds()), [id])
})

test('deleting a chat takes its files even if a draft held them while unsent, and lets go of the holds', async () => {
  const id = await upload('b.txt')
  await call('POST', '/api/chat/uploads/hold', { ids: [id] })
  const thread = { id: 'heldchat01', kind: 'regular', messages: [{ id: 'm1', role: 'user', content: 'x', createdAt: 1, attachments: [{ id, name: 'b.txt', mime: 'text/plain', size: 1, kind: 'text' }] }], createdAt: 1, updatedAt: 1 }
  assert.equal((await call('PUT', '/api/threads/heldchat01', thread)).status, 200)
  assert.equal((await call('DELETE', '/api/threads/heldchat01')).status, 200)
  assert.equal(stored(id), false)
  assert.equal(holds()[id], undefined)
})

test('a draft deleting its own file lets go of it, and the file goes', async () => {
  const id = await upload('c.txt')
  await call('POST', '/api/chat/uploads/hold', { ids: [id] })
  assert.ok(holds()[id])
  const r = await call('DELETE', `/api/chat/uploads/${id}`)
  assert.deepEqual(r.body, { ok: true })
  assert.equal(holds()[id], undefined)
  assert.equal(stored(id), false)
})

test('while a chat or project cannot be read, no upload is deleted as unused', async () => {
  const [sent, shared] = [await upload('sent.txt'), await upload('shared.txt')]
  const file = (id) => ({ id, name: 'x.txt', mime: 'text/plain', size: 1, kind: 'text' })
  const chat = (id, upload) => ({ id, kind: 'regular', messages: [{ id: 'm1', role: 'user', content: 'x', createdAt: 1, attachments: [file(upload)] }], createdAt: 1, updatedAt: 1 })
  // The chat that sent the first file is damaged: its own delete route cannot tell it was sent.
  const damaged = join(B.root, 'data', 'threads', 'damaged01.json')
  mkdirSync(join(B.root, 'data', 'threads'), { recursive: true })
  writeFileSync(damaged, JSON.stringify(chat('damaged01', sent)).slice(0, -5))
  assert.equal((await call('DELETE', `/api/chat/uploads/${sent}`)).status, 500)
  assert.ok(stored(sent))
  rmSync(damaged)
  // The project that shares the second is damaged: deleting the chat it came from leaves the file.
  const { body: { project } } = await call('POST', '/api/chat/projects', { name: 'Fictional' })
  assert.equal((await call('PUT', '/api/threads/sharer01', chat('sharer01', shared))).status, 200)
  assert.equal((await call('POST', `/api/chat/projects/${project.id}/files`, { uploadIds: [shared] })).status, 200)
  const record = join(B.root, 'data', 'chat-projects', project.id, 'project.json')
  const whole = readFileSync(record, 'utf8')
  writeFileSync(record, whole.slice(0, -5))
  assert.equal((await call('DELETE', '/api/threads/sharer01')).status, 200)
  assert.ok(stored(shared))
  writeFileSync(record, whole)
})

test('moving notes up to a project whose memory is long keeps all of it', async () => {
  const { body: { project } } = await call('POST', '/api/chat/projects', { name: 'Long memory' })
  const { body: { project: folder } } = await call('POST', '/api/chat/projects', { name: 'Folder', parentId: project.id })
  const memory = (id) => join(B.root, 'data', 'chat-projects', id, 'memory.md')
  const long = Array.from({ length: 5_000 }, (_, i) => `- fictional note ${i}`).join('\n')
  writeFileSync(memory(project.id), long)
  writeFileSync(memory(folder.id), '- from the folder\n')
  const r = await call('POST', `/api/chat/projects/${folder.id}/memory/move`, { entries: ['- from the folder'] })
  assert.equal(r.body.moved, 1, JSON.stringify(r.body))
  assert.equal(readFileSync(memory(project.id), 'utf8'), `${long}\n- from the folder`)
  // An agent adds a note after the request started and before its body is in: the move keeps it.
  writeFileSync(memory(folder.id), '- move me\n')
  const body = JSON.stringify({ entries: ['- move me'] })
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(`${B.base}/api/chat/projects/${folder.id}/memory/move`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json', 'content-length': body.length } }, (res) => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    req.write(body.slice(0, 5))
    // Long enough for the bridge to have read what it reads before the body.
    setTimeout(() => { writeFileSync(memory(folder.id), '- move me\n- written meanwhile\n'); req.end(body.slice(5)) }, 300)
  })
  assert.equal(status, 200)
  assert.match(readFileSync(memory(folder.id), 'utf8'), /written meanwhile/)
})

test("a totem's long memory is saved whole", async () => {
  const { body: { job } } = await call('POST', '/api/jobs', { name: 'Fictional watcher', prompt: 'Watch.', schedule: { type: 'daily', time: '09:00' }, enabled: false })
  const memory = Array.from({ length: 5_000 }, (_, i) => `- fictional entry ${i}`).join('\n')
  const r = await call('PUT', `/api/totems/${job.id}/memory`, { memory })
  assert.equal(r.body.memory, memory)
})

test('a deleted chat leaves a file another chat also uses, even when that chat cannot be read', async () => {
  const id = await upload('both.txt')
  const chat = (name) => ({ id: name, kind: 'regular', messages: [{ id: 'm1', role: 'user', content: 'x', createdAt: 1, attachments: [{ id, name: 'both.txt', mime: 'text/plain', size: 1, kind: 'text' }] }], createdAt: 1, updatedAt: 1 })
  const threads = join(B.root, 'data', 'threads')
  const uses = chat('x').messages[0].attachments
  // The other places a chat keeps a file: a message waiting in its queue, and one sent into a running reply.
  for (const [name, holder] of Object.entries({
    queued01: { messages: [], queue: [{ id: 'q1', text: 'later', attachments: uses }], queueHeld: true },
    steered1: { messages: [{ id: 'm1', role: 'assistant', content: 'x', createdAt: 1, parts: [{ type: 'steer', id: 's1', text: 'look', attachments: uses }] }] },
  })) {
    writeFileSync(join(threads, `${name}.json`), JSON.stringify({ ...chat(name), ...holder }))
    assert.equal((await call('PUT', '/api/threads/source01', chat('source01'))).status, 200)
    assert.equal((await call('DELETE', '/api/threads/source01')).status, 200)
    assert.ok(stored(id), name)
    rmSync(join(threads, `${name}.json`))
  }
  for (const name of ['first001', 'second01', 'third001']) assert.equal((await call('PUT', `/api/threads/${name}`, chat(name))).status, 200)
  assert.equal((await call('DELETE', '/api/threads/first001')).status, 200)
  assert.ok(stored(id), 'two chats still use it')
  const damaged = join(B.root, 'data', 'threads', 'third001.json')
  const whole = readFileSync(damaged, 'utf8')
  writeFileSync(damaged, whole.slice(0, -5))
  assert.equal((await call('DELETE', '/api/threads/second01')).status, 200)
  assert.ok(stored(id), 'the damaged chat may use it')
  writeFileSync(damaged, whole)
  const holdsFile = join(B.root, 'data', 'upload-holds.json')
  const held = readFileSync(holdsFile, 'utf8')
  assert.equal((await call('PUT', '/api/threads/fourth01', chat('fourth01'))).status, 200)
  assert.equal((await call('DELETE', '/api/threads/third001')).status, 200)
  writeFileSync(holdsFile, '{not json')
  assert.equal((await call('DELETE', '/api/threads/fourth01')).status, 200)
  assert.ok(stored(id), 'the holds cannot be read')
  writeFileSync(holdsFile, held)
  assert.equal((await call('PUT', '/api/threads/fifth001', chat('fifth001'))).status, 200)
  assert.equal((await call('DELETE', '/api/threads/fifth001')).status, 200)
  assert.equal(stored(id), false, 'nobody uses it now')
})

test('a change that needs a memory or project that cannot be read is refused before anything is saved', async () => {
  const block = (path) => { rmSync(path, { force: true }); mkdirSync(path, { recursive: true }) } // a folder in the file's place: unreadable for any user
  const { body: { project } } = await call('POST', '/api/chat/projects', { name: 'Before' })
  const dir = join(B.root, 'data', 'chat-projects', project.id)
  block(join(dir, 'memory.md'))
  assert.equal((await call('PATCH', `/api/chat/projects/${project.id}`, { name: 'After' })).status, 500)
  assert.equal(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).name, 'Before')

  const chat = { id: 'mover001', kind: 'regular', title: 'Stays', messages: [{ id: 'm1', role: 'user', content: 'x', createdAt: 1 }], createdAt: 1, updatedAt: 1 }
  assert.equal((await call('PUT', '/api/threads/mover001', chat)).status, 200)
  writeFileSync(join(dir, 'project.json'), '{"name":')
  assert.equal((await call('PUT', '/api/threads/mover001', { projectId: project.id })).status, 500)
  assert.equal(JSON.parse(readFileSync(join(B.root, 'data', 'threads', 'mover001.json'), 'utf8')).projectId ?? null, null)
  rmSync(dir, { recursive: true })

  const { body: { job } } = await call('POST', '/api/jobs', { name: 'Fictional reader', prompt: 'Read.', schedule: { type: 'daily', time: '09:00' }, enabled: false })
  const memory = join(B.root, 'data', 'totems', job.id, 'memory.md')
  block(memory)
  assert.equal((await call('PUT', `/api/totems/${job.id}/memory`, { memory: 'new' })).status, 500)
  const card = { type: 'totem-proposal', id: 'p1', totemId: job.id, status: 'pending', memoryNote: '- a fictional note' }
  const saved = join(B.root, 'data', 'threads', 'offer001.json')
  writeFileSync(saved, JSON.stringify({ id: 'offer001', kind: 'regular', messages: [{ id: 'm1', role: 'assistant', content: 'x', createdAt: 1, parts: [card] }], createdAt: 1, updatedAt: 1 }))
  // Accepting is the owner's: sign in and set the approval code.
  const password = 'a fictional password'
  const setup = await fetch(`${B.base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: await setupToken(B.output), password }) })
  const cookie = setup.headers.get('set-cookie').split(';')[0]
  const { body: { code } } = await call('POST', '/api/auth/approval-code', { password }, { cookie })
  const accept = () => call('POST', '/api/totems/proposal', { threadId: 'offer001', messageId: 'm1', partId: 'p1', action: 'accept' }, { cookie, 'x-totem-approval-code': code })
  const status = () => JSON.parse(readFileSync(saved, 'utf8')).messages[0].parts[0].status
  assert.equal((await accept()).status, 500)
  assert.equal(status(), 'pending')
  rmSync(memory, { recursive: true })
  assert.equal((await accept()).status, 200)
  assert.equal(status(), 'accepted')
  assert.match(readFileSync(memory, 'utf8'), /a fictional note/)
})

test('draft snapshots require sign-in, serialize racing writers and keep their uploads', async () => {
  const path = '/api/chat/drafts'
  for (const method of ['GET', 'PUT']) assert.equal((await call(method, path, undefined, {})).status, 401)
  const { body: initial } = await call('GET', path)
  assert.deepEqual(initial.drafts, {})
  const id = await upload('draft.txt')
  const attachment = { id, name: 'draft.txt', kind: 'text', size: 4, mime: 'text/plain', url: 'https://example.org' }
  const draft = { key: 'new:home', place: { kind: 'home' }, text: 'draft', createdAt: 1, updatedAt: 1, attachments: [attachment] }
  const save = (text) => call('PUT', path, { version: initial.version, drafts: { [draft.key]: { ...draft, text } } })
  const results = await Promise.all([save('one'), save('two')])
  const won = results.filter((r) => r.body.saved)
  assert.equal(won.length, 1)
  const { body: latest } = await call('GET', path)
  assert.equal(won[0].body.version, latest.version)
  assert.deepEqual(results.find((r) => !r.body.saved).body, latest)
  assert.deepEqual((await call('GET', path + '?since=' + latest.version)).body, { version: latest.version })
  assert.match(latest.drafts[draft.key].attachments[0].url, /^\/api\/chat\/uploads\//)
  assert.equal((await call('PUT', path, { version: latest.version, drafts: { broken: {} } })).status, 400)
  assert.deepEqual((await call('GET', path)).body, latest)
  assert.equal((await call('DELETE', '/api/chat/uploads/' + id)).body.ok, false)
  assert.ok(stored(id))
  assert.equal((await call('PUT', path, { version: latest.version, drafts: {} })).body.saved, true)
  assert.equal(stored(id), false, 'the earlier removal completed after the snapshot let go')
  assert.equal((await call('DELETE', '/api/chat/uploads/' + id)).body.ok, true)
})

test('a deleted chat loses its synced draft and an offline client cannot republish it', async () => {
  const id = 'chatdraft01'
  const path = '/api/chat/drafts'
  const draft = { key: id, text: 'later', place: { kind: 'home' }, attachments: [], createdAt: 1, updatedAt: 1 }
  const save = (version: string) => call('PUT', path, { version, drafts: { [id]: draft } })
  assert.equal((await call('PUT', '/api/threads/' + id, { id, kind: 'regular', messages: [] })).status, 200)
  const saved = await save((await call('GET', path)).body.version)
  assert.deepEqual(saved.body.missing, [])
  assert.equal((await call('DELETE', '/api/threads/' + id)).status, 200)
  const stale = await save(saved.body.version)
  assert.deepEqual(stale.body.drafts, {})
  const retry = await save(stale.body.version)
  assert.deepEqual(retry.body.missing, [id])
  assert.deepEqual((await call('GET', path)).body.drafts, {})
})
