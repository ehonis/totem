// Run with: node --test chat/files-bridge.test.ts
//
// The auth of the chat-file routes against a real bridge.ts. A reply's file link
// once opened `{"error":"unauthorized"}` in the canvas: the dashboard was unlocked
// with BRIDGE_SECRET (no session cookie), and the canvas read the file without the
// bearer. Every opener now reads from a signed link (chat/files.ts link()), and
// that link must open exactly its file without credentials and nothing else.
//
// The bridge runs from a shadow checkout (a temp dir of symlinks to this repo with
// its own empty data/), on its own port, with no scheduler, and is stopped at the end.

import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'

const SECRET = 'files-bridge-test-secret'

const B: Record<string, any> = {}
const bearer = { authorization: `Bearer ${SECRET}` }
const get = (path, { headers = {}, method = 'GET' } = {}) => fetch(`${B.base}${path}`, { method, headers, redirect: 'manual' })
const raw = (p) => `/api/chat/files/raw?path=${encodeURIComponent(p)}`

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-files-bridge-')))
  shadowCheckout(root)
  B.root = root
  B.thread = join(root, 'data', 'chat-outputs', 'thread-files-1')
  mkdirSync(B.thread, { recursive: true })
  mkdirSync(join(root, 'user-home'))
  B.page = join(B.thread, 'stays.html')
  B.other = join(B.thread, 'other.txt')
  writeFileSync(B.page, '<!doctype html><h1>Stays</h1>')
  writeFileSync(B.other, 'other')
  writeFileSync(join(root, 'data', 'auth.json'), '{}')

  Object.assign(B, await startBridge(root, { HOME: join(root, 'user-home'), BRIDGE_SECRET: SECRET, AGENT_CWD: root }))
})

after(async () => {
  await B.stop?.()
  if (B.root) await removeTree(B.root)
})

test('the raw route still needs a sign-in or the bearer', async () => {
  assert.equal((await get(raw(B.page))).status, 401)
  const r = await get(raw(B.page), { headers: bearer })
  assert.equal(r.status, 200)
  assert.equal(await r.text(), '<!doctype html><h1>Stays</h1>')
})

test('a link is minted only for a caller already in, and only for a file Totem shares', async () => {
  assert.equal((await get(`/api/chat/files/link?path=${encodeURIComponent(B.page)}`)).status, 401)
  const r = await get(`/api/chat/files/link?path=${encodeURIComponent(B.page)}`, { headers: bearer })
  assert.equal(r.status, 200)
  const link = await r.json() as any
  assert.equal(link.path, B.page)
  assert.equal(link.mime, 'text/html')
  assert.match(link.url, /^\/api\/chat\/files\/raw\?path=.+&exp=\d+&sig=[\w-]{43}$/)
  assert.equal((await get(`/api/chat/files/link?path=${encodeURIComponent(join(B.root, 'data', 'auth.json'))}`, { headers: bearer })).status, 403)
  assert.equal((await get(`/api/chat/files/link?path=${encodeURIComponent('/etc/passwd')}`, { headers: bearer })).status, 403)
})

test('a signed link opens its file with no credentials at all, HEAD included', async () => {
  const { url } = await (await get(`/api/chat/files/link?path=${encodeURIComponent(B.page)}`, { headers: bearer })).json() as any
  const r = await get(url)
  assert.equal(r.status, 200)
  assert.equal(await r.text(), '<!doctype html><h1>Stays</h1>')
  // HTML from Totem's origin is never shown as a page: the canvas sandboxes it.
  assert.match(r.headers.get('content-disposition'), /^attachment/)
  const head = await get(url, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String('<!doctype html><h1>Stays</h1>'.length))
  assert.match((await get(`${url}&download=1`)).headers.get('content-disposition'), /^attachment/)
})

test('a signature opens nothing but its own path, in its own spelling', async () => {
  const { url } = await (await get(`/api/chat/files/link?path=${encodeURIComponent(B.page)}`, { headers: bearer })).json() as any
  const q = new URL(url, B.base).searchParams
  const swapped = `/api/chat/files/raw?path=${encodeURIComponent(B.other)}&exp=${q.get('exp')}&sig=${q.get('sig')}`
  assert.equal((await get(swapped)).status, 401)
  const tampered = url.replace(/sig=([\w-])/, (_, c) => `sig=${c === 'A' ? 'B' : 'A'}`)
  assert.equal((await get(tampered)).status, 401)
  const later = url.replace(/exp=(\d+)/, (_, n) => `exp=${Number(n) + 1}`)
  assert.equal((await get(later)).status, 401)
  // Another spelling of the route goes through the sign-in gate, signature or not.
  assert.equal((await get(url.replace('/api/chat/files/raw?', '/api/chat/files/raw/?'))).status, 401)
  assert.equal((await get(url.replace('/api/', '/api//'))).status, 401)
  // The signature is not a sign-in: it opens no other route.
  assert.equal((await get(`/api/chat/files?thread=thread-files-1&sig=${q.get('sig')}`)).status, 401)
})

test('the listing carries no links: a row signs its file when it is clicked', async () => {
  const { entries } = await (await get('/api/chat/files?thread=thread-files-1', { headers: bearer })).json() as any
  assert.ok(entries.some((e) => e.path === B.page))
  assert.ok(entries.every((e) => e.url === undefined))
})

test('media seeks and bounded reads work on signed outputs and uploads', async () => {
  const path = join(B.thread, 'recording.mp4')
  writeFileSync(path, '0123456789')
  const link = await get('/api/chat/files/link?path=' + encodeURIComponent(path), { headers: bearer })
  const upload = await fetch(B.base + '/api/chat/uploads?name=recording.mp4', {
    method: 'POST', headers: { ...bearer, 'content-type': 'application/octet-stream' }, body: '0123456789',
  })
  assert.equal(upload.status, 201)
  for (const source of [link, upload]) {
    const { url } = await source.json() as { url: string }
    const range = (bytes: string) => get(url, { headers: { range: 'bytes=' + bytes } })
    const part = await range('2-4')
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-type'), 'video/mp4')
    assert.match(part.headers.get('content-disposition'), /^inline/)
    assert.equal(part.headers.get('content-range'), 'bytes 2-4/10')
    assert.equal(await part.text(), '234')
    assert.equal(await (await range('-2')).text(), '89')
    assert.equal(await (await range('8-')).text(), '89')
    assert.equal((await range('10-')).status, 416)
    const download = await get(url + '&download=1')
    assert.match(download.headers.get('content-disposition'), /^attachment/)
    assert.equal(await download.text(), '0123456789')
  }
})

test('a deleted note answers 404 in words, never with where it was on disk', async () => {
  mkdirSync(join(B.root, 'data', 'brain', 'home'), { recursive: true })
  const note = join(B.root, 'data', 'brain', 'home', 'plants.md')
  writeFileSync(note, '# Plants\n')
  const read = () => get('/api/brain/note?path=home%2Fplants.md', { headers: bearer })
  assert.equal((await (await read()).json() as any).markdown, '# Plants\n')
  rmSync(note)
  const gone = await read()
  assert.equal(gone.status, 404)
  assert.deepEqual(await gone.json(), { error: 'This note is no longer there.' })
  // A folder in its path that is now a file is the same to the reader.
  writeFileSync(join(B.root, 'data', 'brain', 'home', 'a.md'), 'x')
  assert.equal((await get('/api/brain/note?path=home%2Fa.md%2Fb.md', { headers: bearer })).status, 404)
})

test('a note outside the notes folder is refused, and no failure says where a note is on disk', async () => {
  const brain = join(B.root, 'data', 'brain')
  const beside = join(B.root, 'data', 'brain-other')
  mkdirSync(join(brain, 'home'), { recursive: true })
  mkdirSync(beside, { recursive: true })
  writeFileSync(join(beside, 'x.md'), 'not his notes')
  symlinkSync(join(beside, 'x.md'), join(brain, 'home', 'out.md'))
  symlinkSync(join(brain, 'home', 'loop.md'), join(brain, 'home', 'loop.md'))
  mkdirSync(join(brain, 'home', 'folder.md'))
  const read = async (path) => {
    const r = await get(`/api/brain/note?path=${encodeURIComponent(path)}`, { headers: bearer })
    return [r.status, await r.text()]
  }
  const invalid = [400, JSON.stringify({ error: 'invalid path' })]
  const cant = [422, JSON.stringify({ error: 'This note can’t be read.' })]
  assert.deepEqual(await read('../brain-other/x.md'), invalid)
  assert.deepEqual(await read('home/out.md'), invalid)
  assert.deepEqual(await read(`home/${'a'.repeat(400)}.md`), invalid)
  assert.deepEqual(await read('home/\0.md'), invalid)
  assert.deepEqual(await read('home/loop.md'), cant)
  assert.deepEqual(await read('home/folder.md'), cant)
  // Nor is it in the graph, which would offer a note that cannot be opened.
  const graph = await (await get('/api/brain', { headers: bearer })).json() as any
  assert.equal(graph.nodes.some((n) => /out\.md|loop\.md/.test(n.id)), false)
})

test('the graph links a person whose name ends in an accent or a bracket, and only whole names', async () => {
  const brain = join(B.root, 'data', 'brain')
  mkdirSync(join(brain, 'people'), { recursive: true })
  mkdirSync(join(brain, 'home'), { recursive: true })
  writeFileSync(join(brain, 'people', 'people.md'), '## José\n\n## Ann (work)\n\n## Rob\n')
  writeFileSync(join(brain, 'home', 'party.md'), 'With José and Ann (work), not Robin.')
  const graph = await (await get('/api/brain', { headers: bearer })).json() as any
  const met = graph.links.filter((l) => l.source === 'note:home/party.md' && l.kind === 'mention').map((l) => l.target)
  assert.deepEqual(met, ['person:josé', 'person:ann (work)'])
})
