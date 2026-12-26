import assert from 'node:assert/strict'
import test from 'node:test'
import { createCliproxyClient } from './client.ts'
import { createCliproxyManager } from './manage.ts'
import { createCliproxyHttpHandler } from './http.ts'

const now = Date.UTC(2026, 10, 6)
function harness(status = 200) {
  const calls = []
  const client = createCliproxyClient({ url: () => 'http://proxy.example.net', key: () => 'test-key', fetch: async (url, init) => {
    const u = new URL(url); calls.push({ path: u.pathname, query: u.search, method: init.method })
    if (u.pathname.endsWith('/credentials')) return Response.json({ files: [{ name: 'a.json', provider: 'claude', auth_index: 'idx' }] })
    return Response.json(status === 200 ? { samples: [{ t: now - 100, auth_index: 'idx', provider: 'claude', windows: { five_hour: { used: 78 }, seven_day: { used: 100 } }, token: 'SECRET' }] } : { error: status === 403 ? 'scoped key: route not allowed' : 'no history' }, { status })
  } })
  const manager = createCliproxyManager({ client, now: () => now })
  return { manager, calls, handler: createCliproxyHttpHandler({ manager, configured: () => true }) }
}

test('authenticated history adapter returns allowlisted data using a fixed history range', async () => {
  const { handler, calls } = harness()
  let result
  const url = new URL('http://totem.example/api/cliproxy/history?hours=99999&auth_index=untrusted')
  const handled = await handler({ method: 'GET' }, { writeHead: (status) => assert.equal(status, 200), end: (body) => { result = JSON.parse(body) } }, url, url.pathname)
  assert.equal(handled, true)
  assert.equal(result.samples[0].accountId, 'claude:proxy:a.json')
  assert.doesNotMatch(JSON.stringify(result), /SECRET|test-key|auth_index/)
  assert.deepEqual(calls[0], { path: '/v8/management/quota/history', query: '?hours=504', method: 'GET' })
})

test('old proxies report unsupported history; scope refusals remain actionable', async () => {
  assert.deepEqual(await harness(404).manager.history(), { supported: false, samples: [] })
  await assert.rejects(harness(403).manager.history(), (e: any) => e.code === 'scope_refused')
})

test('the history store gets the answer as bytes, for the hours it asks, with no more of a login than its id', async () => {
  const { manager, calls } = harness()
  const { body, files } = await manager.historyRaw(3)
  assert.ok(body instanceof ArrayBuffer)
  assert.equal(JSON.parse(new TextDecoder().decode(body)).samples.length, 1)
  assert.deepEqual(files, [{ name: 'a.json', provider: 'claude', auth_index: 'idx' }])
  assert.equal(calls[0].query, '?hours=3')
  assert.equal(await harness(404).manager.historyRaw(3), null)
  await assert.rejects(harness(403).manager.historyRaw(3), (e: any) => e.code === 'scope_refused')
  assert.equal(await createCliproxyManager({ client: createCliproxyClient({ url: () => '', key: () => '' }) }).historyRaw(3), null)
})

test('a large history goes gzipped to a client that takes it, and plain to one that does not', async () => {
  const { gunzipSync } = await import('node:zlib')
  const samples = Array.from({ length: 400 }, (_, i) => ({ t: now - i * 60_000, auth_index: 'idx', provider: 'claude', windows: { five_hour: { used: i % 100 }, seven_day: { used: 40 } } }))
  const client = createCliproxyClient({ url: () => 'http://proxy.example.net', key: () => 'test-key', fetch: async (url) => {
    if (new URL(url).pathname.endsWith('/credentials')) return Response.json({ files: [{ name: 'a.json', provider: 'claude', auth_index: 'idx' }] })
    return Response.json({ samples })
  } })
  const handler = createCliproxyHttpHandler({ manager: createCliproxyManager({ client, now: () => now }), configured: () => true })
  const url = new URL('http://totem.example/api/cliproxy/history')
  const fetchOnce = async (headers) => {
    let head
    let body
    await handler({ method: 'GET', headers }, { writeHead: (status, h) => { head = { status, ...h } }, end: (b) => { body = b } }, url, url.pathname)
    return { head, body }
  }
  const packed = await fetchOnce({ 'accept-encoding': 'gzip, deflate, br' })
  assert.equal(packed.head.status, 200)
  assert.equal(packed.head['content-encoding'], 'gzip')
  assert.equal(packed.head.vary, 'accept-encoding')
  const unpacked = JSON.parse(gunzipSync(packed.body).toString('utf8'))
  assert.equal(unpacked.samples.length, 400)
  const plain = await fetchOnce({})
  assert.equal(plain.head['content-encoding'], undefined)
  assert.equal(packed.body.length < Buffer.byteLength(plain.body) / 4, true)
  assert.deepEqual(JSON.parse(plain.body), unpacked)
})
