import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { GZIP_MIN_BYTES, acceptsGzip, etagEligible, etagMatches, etagResponse, weakEtag } from './etag.ts'
import { closeTodoDatabase, openTodoDatabase } from '../todos/db.ts'
import { createGoalHttpHandler } from '../goals/http.ts'
import { createGoalService } from '../goals/service.ts'
import { createProjectStore } from '../chat/projects.ts'
import { createUploadStore } from '../chat/uploads.ts'

// A server shaped like the bridge's /api/ gate: etagResponse first, then a
// handler that answers the way the bridge's modules do.
async function serve(handler) {
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0]
    etagResponse(req, res, path)
    handler(req, res, path)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  return {
    get: (path, headers = {}, method = 'GET') => fetch(base + path, { method, headers }),
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

test('a read route answers with a weak ETag, then 304 for the same body', async (t) => {
  let todos = [{ id: 't1', content: 'Buy milk' }]
  const server = await serve((req, res) => sendJson(res, 200, { todos }))
  t.after(server.close)

  const first = await server.get('/api/todos')
  assert.equal(first.status, 200)
  const etag = first.headers.get('etag')
  assert.match(etag, /^W\/"[\w-]+"$/)
  assert.equal(first.headers.get('cache-control'), 'private, no-cache')
  assert.deepEqual(await first.json(), { todos })

  const again = await server.get('/api/todos', { 'if-none-match': etag })
  assert.equal(again.status, 304)
  assert.equal(again.headers.get('etag'), etag)
  assert.equal(await again.text(), '')

  todos = [...todos, { id: 't2', content: 'Call the bank' }]
  const changed = await server.get('/api/todos', { 'if-none-match': etag })
  assert.equal(changed.status, 200)
  assert.notEqual(changed.headers.get('etag'), etag)
  assert.deepEqual(await changed.json(), { todos })
})

test('the query string is part of what is tagged', async (t) => {
  const server = await serve((req, res) => sendJson(res, 200, { url: req.url }))
  t.after(server.close)
  const week = await server.get('/api/habits?days=7')
  assert.ok(week.headers.get('etag'))
  const year = await server.get('/api/habits?days=371', { 'if-none-match': week.headers.get('etag') })
  assert.equal(year.status, 200)
  assert.notEqual(year.headers.get('etag'), week.headers.get('etag'))
  assert.deepEqual(await year.json(), { url: '/api/habits?days=371' })
})

test('every way the modules answer is tagged: setHeader + end, writeHead with a status message, a Buffer', async (t) => {
  const server = await serve((req, res, path) => {
    if (path === '/api/lists') { res.setHeader('content-type', 'application/json'); res.end('{"lists":[]}'); return }
    if (path === '/api/goals') { res.writeHead(200, 'OK', { 'content-type': 'application/json' }); res.end(Buffer.from('{"goals":[]}')); return }
    sendJson(res, 404, { error: 'not found' })
  })
  t.after(server.close)
  for (const path of ['/api/lists', '/api/goals']) {
    const r = await server.get(path)
    assert.equal(r.status, 200, path)
    assert.ok(r.headers.get('etag'), path)
    assert.equal((await server.get(path, { 'if-none-match': r.headers.get('etag') })).status, 304, path)
  }
})

test('excluded routes never get an ETag or a 304, even for If-None-Match: *', async (t) => {
  const server = await serve((req, res) => sendJson(res, 200, { ok: true, at: 1 }))
  t.after(server.close)
  const excluded = [
    '/api/usage', '/api/ai-usage', '/api/assistant-usage', '/api/jobs', '/api/runs', '/api/runs/r1',
    '/api/chat/runs', '/api/chat/runs/thread-1/stream', '/api/ai-usage/stream',
    '/api/ai/settings', '/api/integrations', '/api/chat/settings', '/api/mcp', '/api/connections',
    '/api/calendar/accounts', '/api/gmail/accounts', '/api/drive/accounts',
    '/api/todos/sheet', '/api/todos/issue-states', '/api/journal/settings',
    '/api/auth/status', '/api/threads/t1/messages', '/health', '/version', '/', '/index.html', '/chat',
    '/api/inbox', '/api/journal', '/api/journal/entries/e1', '/api/goals/search', '/api/search',
  ]
  // The same server tags a listed route, so the checks below are not vacuous.
  assert.ok((await server.get('/api/todos')).headers.get('etag'))
  for (const path of excluded) {
    const r = await server.get(path, { 'if-none-match': '*' })
    assert.equal(r.status, 200, path)
    assert.equal(r.headers.get('etag'), null, path)
    assert.equal(r.headers.get('cache-control'), null, path)
    await r.arrayBuffer()
  }
})

test('only a whole 200 JSON body is tagged: not a write, an error, other content, no-store or another method', async (t) => {
  const server = await serve((req, res, path) => {
    if (req.method === 'POST') return sendJson(res, 200, { todo: { id: 't1' } })
    if (path === '/api/threads') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write('data: 1\n\n')
      res.end('data: 2\n\n')
      return
    }
    if (path === '/api/goals') return sendJson(res, 500, { error: 'boom' })
    if (path === '/api/calendar') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('hi'); return }
    if (path === '/api/notifications') { res.setHeader('cache-control', 'no-store'); return sendJson(res, 200, { items: [] }) }
    sendJson(res, 200, {})
  })
  t.after(server.close)
  assert.equal((await server.get('/api/lists', { 'if-none-match': '*' })).status, 304)

  const stream = await server.get('/api/threads', { 'if-none-match': '*' })
  assert.equal(stream.headers.get('etag'), null)
  assert.equal(stream.headers.get('cache-control'), 'no-cache')
  assert.equal(await stream.text(), 'data: 1\n\ndata: 2\n\n')

  for (const [path, method, status] of [['/api/todos', 'POST', 200], ['/api/goals', 'GET', 500], ['/api/calendar', 'GET', 200], ['/api/notifications', 'GET', 200]] as [string, string, number][]) {
    const r = await server.get(path, { 'if-none-match': '*' }, method)
    assert.equal(r.status, status, path)
    assert.equal(r.headers.get('etag'), null, `${method} ${path}`)
    await r.arrayBuffer()
  }
})

test('If-None-Match uses the weak comparison and reads a list', () => {
  const etag = weakEtag('{"a":1}')
  const opaque = etag.slice(2)
  assert.ok(etagMatches(etag, etag))
  assert.ok(etagMatches(opaque, etag))
  assert.ok(etagMatches(`W/"other", ${etag}`, etag))
  assert.ok(etagMatches('*', etag))
  assert.ok(!etagMatches('W/"other"', etag))
  assert.ok(!etagMatches(undefined, etag))
})

test('the allow list covers record ids but not their sub-routes', () => {
  assert.ok(etagEligible('GET', '/api/todos/t1'))
  assert.ok(etagEligible('GET', '/api/goals/g1'))
  assert.ok(etagEligible('GET', '/api/lists/l1'))
  // One chat's window; never a write to it, nor a path below it.
  assert.ok(etagEligible('GET', '/api/threads/abc-123'))
  assert.ok(!etagEligible('PUT', '/api/threads/abc-123'))
  assert.ok(!etagEligible('GET', '/api/threads/abc/x'))
  assert.ok(!etagEligible('GET', '/api/todos/connectors/sheet'))
  assert.ok(!etagEligible('GET', '/api/lists/l1/items'))
  assert.ok(!etagEligible('HEAD', '/api/todos'))
  assert.ok(!etagEligible('GET', '/api/goals/search'))
  assert.ok(!etagEligible('GET', '/api/todos/sheet'))
})

test('the real goals routes: the list is tagged, a typed search is not', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'totem-etag-goals-'))
  // openTodoDatabase, createGoalService and createGoalHttpHandler type their options from
  // their defaults alone (todos/, goals/), so the options are cast here.
  const db = openTodoDatabase({ file: join(dir, 'todos.db') } as any)
  const service = createGoalService({ db, actionLog: { record() {} }, timeZone: 'UTC' } as any)
  const handler = createGoalHttpHandler({ service } as any)
  const server = await serve(async (req, res) => {
    if (!await handler(req, res, new URL(req.url, 'http://localhost'))) sendJson(res, 404, { error: 'no route' })
  })
  t.after(async () => { await server.close(); closeTodoDatabase(db); rmSync(dir, { recursive: true, force: true }) })

  const list = await server.get('/api/goals?period=this_week')
  assert.equal(list.status, 200)
  assert.ok(list.headers.get('etag'))
  assert.equal((await server.get('/api/goals?period=this_week', { 'if-none-match': list.headers.get('etag') })).status, 304)

  const search = await server.get('/api/goals/search?q=marathon', { 'if-none-match': '*' })
  assert.equal(search.status, 200)
  assert.equal(search.headers.get('etag'), null)
  assert.equal(search.headers.get('cache-control'), null)
})

test('the chat projects list is kept, one project with its memory and file list is not', async (t) => {
  assert.ok(etagEligible('GET', '/api/chat/projects'))
  assert.ok(!etagEligible('GET', '/api/chat/projects/p1'))
  assert.ok(!etagEligible('GET', '/api/chat/projects/p1/files/abcdefgh'))
  assert.ok(!etagEligible('POST', '/api/chat/projects'))

  // Built as the bridge's projectSummary builds it, picture link and counts included:
  // it reads the same twice, so the phone's 30 s poll is a bodiless 304.
  const dir = mkdtempSync(join(tmpdir(), 'totem-etag-projects-'))
  const store = createProjectStore({ dir: join(dir, 'projects') })
  const uploads = createUploadStore({ dir: join(dir, 'uploads'), secret: 'test-secret' } as any) // chat/uploads.ts types its options from defaults alone
  const work = await store.create({ name: 'Work', icon: 'briefcase', image: 'abcdefgh12345678' })
  await store.create({ name: 'Launch', parentId: work.id })
  const threads = [{ id: 'c1', projectId: work.id }]
  const summary = (p) => ({ ...p, files: undefined, ...(p.image ? { imageUrl: uploads.urlFor(p.image) } : {}), fileCount: p.files.length, chatCount: threads.filter((x) => x.projectId === p.id).length })
  const server = await serve(async (req, res) => sendJson(res, 200, { projects: (await store.list()).map(summary) }))
  t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }) })

  const list = await server.get('/api/chat/projects')
  assert.equal(list.status, 200)
  const body: any = await list.json()
  assert.deepEqual(body.projects.map((p) => [p.name, p.chatCount, p.fileCount]), [['Launch', 0, 0], ['Work', 1, 0]])
  assert.match(body.projects[1].imageUrl, /^\/api\/chat\/uploads\/abcdefgh12345678\?sig=/)
  assert.equal((await server.get('/api/chat/projects', { 'if-none-match': list.headers.get('etag') })).status, 304)
})

test('the habits answer carries no clock or file path, so an unchanged tracker can 304', () => {
  const bridge = readFileSync(join(import.meta.dirname, '..', 'bridge.ts'), 'utf8')
  const fn = bridge.slice(bridge.indexOf('async function buildHabitsPayload('))
  const ret = fn.slice(0, fn.indexOf('\n}\n')).split('\n').filter((l) => /^\s*return \{/.test(l)).at(-1)
  assert.ok(ret, 'buildHabitsPayload returns an object literal')
  assert.doesNotMatch(ret, /generatedAt|new Date|Date\.now|HABITS_FILE|source/)
})

test('the bridge tags only behind the /api/ sign-in gate, and HTML stays no-cache', () => {
  const bridge = readFileSync(join(import.meta.dirname, '..', 'bridge.ts'), 'utf8')
  const calls = bridge.match(/etagResponse\(req, res, path\)/g) || []
  assert.equal(calls.length, 1)
  const gate = bridge.indexOf("if (!authorized(req)) return send(res, 401, { error: 'unauthorized' })\n    if (refusedAsCrossSite(req, res)) return")
  const call = bridge.indexOf('etagResponse(req, res, path)')
  assert.ok(gate > 0 && call > gate && call - gate < 400, 'etagResponse runs right after the auth gate')

  // serveStatic (http/static.ts since #385): index.html and the SPA fallback are no-cache; only /assets/ and /models/ are immutable.
  assert.match(bridge, /const serveStatic = createStaticHandler\(\{ webDir: WEB_DIR \}\)/)
  const serveStatic = readFileSync(join(import.meta.dirname, 'static.ts'), 'utf8')
  assert.match(serveStatic, /immutable \? \{ 'cache-control': 'public, max-age=31536000, immutable' \} : \{ 'cache-control': 'no-cache' \}/)
  assert.match(serveStatic, /'content-type': 'text\/html; charset=utf-8', 'cache-control': 'no-cache'/)
  assert.doesNotMatch(serveStatic, /etag/i)
})

// node:http, which neither asks for nor undoes gzip on its own, so the bytes on the wire show.
function rawGet(port, path, headers) {
  return new Promise<any>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject)
  })
}

test('a big tagged body goes gzipped to a client that takes it, under the same ETag', async (t) => {
  const threads = Array.from({ length: 400 }, (_, i) => ({ id: `t${i}`, title: `Chat number ${i}`, messages: [{ content: 'hello '.repeat(20) }] }))
  const server = http.createServer((req, res) => { etagResponse(req, res, '/api/threads'); sendJson(res, 200, { threads }) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const { port } = server.address() as import('node:net').AddressInfo
  const plain = JSON.stringify({ threads })
  assert.ok(Buffer.byteLength(plain) > GZIP_MIN_BYTES)

  const zipped = await rawGet(port, '/api/threads?view=summary', { 'accept-encoding': 'gzip, deflate, br' })
  assert.equal(zipped.status, 200)
  assert.equal(zipped.headers['content-encoding'], 'gzip')
  assert.equal(zipped.headers.vary, 'accept-encoding')
  assert.ok(zipped.body.length < plain.length / 2)
  assert.equal(gunzipSync(zipped.body).toString(), plain)

  const identity = await rawGet(port, '/api/threads?view=summary', {})
  assert.equal(identity.headers['content-encoding'], undefined)
  assert.equal(identity.body.toString(), plain)
  // One body, one tag, whichever way it travelled: a 304 still answers either.
  assert.equal(zipped.headers.etag, identity.headers.etag)
  const again = await rawGet(port, '/api/threads?view=summary', { 'accept-encoding': 'gzip', 'if-none-match': zipped.headers.etag })
  assert.equal(again.status, 304)
  assert.equal(again.headers.vary, 'accept-encoding')
  assert.equal(again.body.length, 0)

  // fetch takes gzip and undoes it.
  assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/api/threads?view=summary`)).json(), { threads })
})

test('a small body, or a client that refuses gzip, goes as it is', async (t) => {
  const server = http.createServer((req, res) => {
    etagResponse(req, res, '/api/todos')
    sendJson(res, 200, req.url.includes('big') ? { pad: 'x'.repeat(GZIP_MIN_BYTES) } : { todos: [] })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const { port } = server.address() as import('node:net').AddressInfo
  assert.equal((await rawGet(port, '/api/todos', { 'accept-encoding': 'gzip' })).headers['content-encoding'], undefined)
  assert.equal((await rawGet(port, '/api/todos?big', { 'accept-encoding': 'gzip;q=0, identity' })).headers['content-encoding'], undefined)
  assert.equal((await rawGet(port, '/api/todos?big', { 'accept-encoding': 'gzip' })).headers['content-encoding'], 'gzip')
})

test('acceptsGzip reads the header as RFC 9110 does', () => {
  assert.equal(acceptsGzip('gzip, deflate, br'), true)
  assert.equal(acceptsGzip('br;q=1.0, gzip;q=0.8, *;q=0.1'), true)
  assert.equal(acceptsGzip('GZIP'), true)
  assert.equal(acceptsGzip('*'), true)
  assert.equal(acceptsGzip('gzip;q=0'), false)
  assert.equal(acceptsGzip('gzip;q=0.0'), false)
  assert.equal(acceptsGzip('identity'), false)
  assert.equal(acceptsGzip('*;q=0.5, gzip;q=0'), false)
  assert.equal(acceptsGzip('gzip;q=0.5, *;q=0'), true)
  assert.equal(acceptsGzip(''), false)
  assert.equal(acceptsGzip(undefined), false)
})
