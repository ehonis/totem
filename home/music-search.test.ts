// Run with: node --test home/music-search.test.ts
//
// service.musicSearch(): the alarm editor's playlist search, a fixed read outside the
// allowlist. It asks Music Assistant's `music_assistant.search` for playlists with its
// response and returns names and URIs only; it writes nothing, and the generic call
// path refuses `music_assistant.search`.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHomeClient } from './client.ts'
import { createHomeHttpHandler } from './http.ts'
import { createHomeService } from './service.ts'
import { startFakeHa } from './testing/fake-ha.ts'

const ENTRIES = [
  { entry_id: 'old01', domain: 'music_assistant', state: 'not_loaded', title: 'Music Assistant (old)' },
  { entry_id: 'ma01', domain: 'music_assistant', state: 'loaded', title: 'Music Assistant' },
]
const many = Array.from({ length: 30 }, (_, i) => ({ media_type: 'playlist', uri: `spotify://playlist/p${i}`, name: `Morning ${i}`, image: 'https://img.example/x.jpg', owner: 'someone', provider: 'spotify' }))

let fake
let client
let service
let entries = ENTRIES
before(async () => {
  fake = await startFakeHa()
  fake.onCommand('config_entries/get', (msg) => entries.filter((e) => !msg.domain || e.domain === msg.domain))
  fake.onService('music_assistant.search', (data) => ({
    artists: [{ media_type: 'artist', uri: 'spotify://artist/a1', name: 'Not a playlist' }],
    tracks: [{ media_type: 'track', uri: 'spotify://track/t1', name: 'Not a playlist either' }],
    playlists: data.name === 'none' ? [] : data.name === 'brown' ? [{ uri: 'spotify://playlist/b1', name: 'Brown Noise 10 Hours' }, { uri: 'spotify://playlist/b2', name: 'Brown Eyed Soul' }] : [{ media_type: 'playlist', uri: 'spotify://playlist/abc', name: 'Wake up gently', image: 'x' }, { name: 'no uri' }, ...many],
  }))
  client = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  service = createHomeService({ client, registryDebounceMs: 10 })
  await service.start()
})
after(async () => {
  await service.stop()
  await fake.close()
})

test('playlists only, name and URI, at most 20, from the loaded Music Assistant entry', async () => {
  const commands = fake.commands.length
  const out = await service.musicSearch('  wake  ')
  assert.equal(out.query, 'wake')
  assert.equal(out.playlists.length, 20)
  assert.deepEqual(out.playlists[0], { name: 'Wake up gently', uri: 'spotify://playlist/abc' })
  for (const p of out.playlists) assert.deepEqual(Object.keys(p).sort(), ['name', 'uri'])
  assert.deepEqual((await service.musicSearch('wake', { limit: 3 })).playlists.length, 3)
  const sent = fake.commands.slice(commands).filter((c) => c.type === 'call_service').map(({ id, ...c }) => c)
  assert.deepEqual(sent[0], {
    type: 'call_service', domain: 'music_assistant', service: 'search',
    service_data: { config_entry_id: 'ma01', name: 'wake', media_type: ['playlist'], limit: 20 }, return_response: true,
  })
  assert.deepEqual((await service.musicSearch('none')).playlists, [])
  // An alarm's brown noise is the `brown` sound, never a streamed playlist of it.
  assert.deepEqual((await service.musicSearch('brown')).playlists.map((p) => p.name), ['Brown Eyed Soul'])
})

test('an empty or long query is refused before Home Assistant', async () => {
  const before = fake.calls.length
  for (const q of ['', '   ', 'x'.repeat(101), null, 42, ['wake']]) {
    await assert.rejects(service.musicSearch(q), (e: any) => e.status === 400 && e.code === 'bad_request', String(q))
  }
  assert.equal(fake.calls.length, before, 'nothing reached HA')
})

test('no loaded Music Assistant entry: 404, and no search is sent', async () => {
  entries = [ENTRIES[0]]
  try {
    const before = fake.calls.length
    await assert.rejects(service.musicSearch('wake'), (e: any) => e.status === 404 && e.code === 'not_found')
    assert.equal(fake.calls.length, before)
  } finally {
    entries = ENTRIES
  }
})

test('call_service refuses music_assistant.search', async () => {
  const data = { config_entry_id: 'ma01', name: 'wake' }
  await assert.rejects(service.callService({ domain: 'music_assistant', service: 'search', data }), (e: any) => e.status === 400 && e.code === 'not_allowed')
  assert.throws(() => service.checkCall({ domain: 'music_assistant', service: 'search', data }), (e: any) => e.code === 'not_allowed')
})

test('GET /api/home/music/search answers the read, and nothing else', async () => {
  const handler = createHomeHttpHandler({ service, configured: () => true })
  const server = createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); await handler(req, res, url, url.pathname) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  try {
    const ok = await fetch(`${base}/api/home/music/search?q=wake`)
    assert.equal(ok.status, 200)
    assert.equal((await ok.json() as any).playlists[0].uri, 'spotify://playlist/abc')
    assert.equal((await fetch(`${base}/api/home/music/search`)).status, 400)
    assert.equal((await fetch(`${base}/api/home/music/search?q=wake`, { method: 'POST' })).status, 404)
  } finally {
    server.close()
  }
})

test('off while Home Assistant is not set up', async () => {
  const off = createHomeService({ client: createHomeClient({ url: () => '', token: () => '' }) })
  await assert.rejects(off.musicSearch('wake'), (e: any) => e.status === 409 && e.code === 'not_configured')
})
