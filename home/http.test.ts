// Run with: node --test home/http.test.ts
// The /api/home routes on a plain http server (the bridge's gate is tested in
// home/bridge.test.ts), against home/testing/fake-ha.ts.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHomeClient } from './client.ts'
import { createHomeService } from './service.ts'
import { createHomeHttpHandler } from './http.ts'
import { startFakeHa, waitFor } from './testing/fake-ha.ts'
import { OWNER_ACTOR } from '../logs/store.ts'

let fake
const S: Record<string, any> = {}
before(async () => {
  fake = await startFakeHa()
  S.on = true
  const client = createHomeClient({ url: () => (S.on ? fake.url : ''), token: () => (S.on ? fake.token : ''), pingEveryMs: 0, backoff: { min: 20, max: 80 } })
  S.service = createHomeService({ client })
  const handler = createHomeHttpHandler({ service: S.service, configured: () => client.configured(), heartbeatMs: 50 })
  S.server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    if (!(await handler(req, res, url, url.pathname))) { res.writeHead(418); res.end() }
  })
  await new Promise<void>((resolve) => S.server.listen(0, '127.0.0.1', resolve))
  S.base = `http://127.0.0.1:${(S.server.address() as import('node:net').AddressInfo).port}`
})
after(async () => {
  await S.service.stop()
  S.server.closeAllConnections()
  await new Promise((resolve) => S.server.close(resolve))
  await fake.close()
})

const call = async (path, { method = 'GET', body }: { method?: string; body?: any; auth?: string } = {}) => {
  const r = await fetch(`${S.base}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: (await r.json().catch(() => null)) as any, headers: r.headers }
}

test('unconfigured: status says so and every other route is a 404', async () => {
  S.on = false
  try {
    const status = await call('/api/home/status')
    assert.equal(status.status, 200)
    assert.equal(status.body.configured, false)
    for (const [method, path] of [['GET', '/api/home/snapshot'], ['GET', '/api/home/events'], ['POST', '/api/home/call'], ['GET', '/api/home/automations'], ['PUT', '/api/home/automations/x'], ['POST', '/api/home/automations/x/trigger']]) {
      assert.equal((await call(path, { method, body: method === 'GET' ? undefined : {} })).status, 404, `${method} ${path}`)
    }
  } finally {
    S.on = true
  }
})

test('other paths are not this handler’s', async () => {
  assert.equal((await fetch(`${S.base}/api/homes`)).status, 418)
})

test('status, snapshot and no ETag caching', async () => {
  const snap = await call('/api/home/snapshot')
  assert.equal(snap.status, 200)
  assert.equal(snap.headers.get('cache-control'), 'no-store')
  assert.equal(snap.headers.get('etag'), null)
  assert.ok(snap.body.entities.some((e) => e.id === 'light.bedroom_lamp'))
  const status = await call('/api/home/status')
  assert.deepEqual(status.body, { configured: true, connected: true, haVersion: fake.version, error: null })
})

test('POST /call: allowed calls go through, others are a 400 that never reaches HA', async () => {
  const before = fake.calls.length
  const refused = await call('/api/home/call', { method: 'POST', body: { domain: 'homeassistant', service: 'restart' } })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.code, 'not_allowed')
  assert.equal((await call('/api/home/call', { method: 'POST', body: { domain: 'shell_command', service: 'x' } })).status, 400)
  assert.equal(fake.calls.length, before)
  const ok = await call('/api/home/call', { method: 'POST', body: { domain: 'switch', service: 'turn_on', target: { entity_id: 'switch.fan_plug' } } })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.changed[0].state, 'on')
  await call('/api/home/call', { method: 'POST', body: { domain: 'switch', service: 'turn_off', target: { entity_id: 'switch.fan_plug' } } })
  const bad = await fetch(`${S.base}/api/home/call`, { method: 'POST', body: '[1]' })
  assert.equal(bad.status, 400)
})

test('automations: list, read, create through `new`, disable, trigger, delete', async () => {
  assert.ok((await call('/api/home/automations')).body.automations.some((a) => a.id === 'totem_alarm_demo'))
  assert.equal((await call('/api/home/automations/1700000000001')).body.config.alias, 'Morning lights')
  assert.equal((await call('/api/home/automations/missing')).status, 404)
  const config = { alias: 'Route test', triggers: [{ trigger: 'time', at: '08:00:00' }], actions: [{ action: 'light.turn_off', target: { entity_id: 'light.kitchen' } }] }
  const made = await call('/api/home/automations/new', { method: 'PUT', body: { config } })
  assert.equal(made.status, 200)
  assert.equal(made.body.created, true)
  await waitFor(async () => (await call('/api/home/automations')).body.automations.some((a) => a.id === made.body.id), { what: 'listed' })
  assert.equal((await call(`/api/home/automations/${made.body.id}/disable`, { method: 'POST' })).body.enabled, false)
  assert.equal((await call(`/api/home/automations/${made.body.id}/trigger`, { method: 'POST' })).status, 200)
  assert.equal((await call(`/api/home/automations/${made.body.id}`, { method: 'PUT', body: { config: { ...config, actions: [{ action: 'homeassistant.restart' }] } } })).status, 400)
  assert.equal((await call(`/api/home/automations/${made.body.id}`, { method: 'DELETE' })).status, 200)
  assert.equal((await call(`/api/home/automations/${made.body.id}/explode`, { method: 'POST' })).status, 404)
})

test('GET /events: the snapshot first, then entity deltas and heartbeats', async () => {
  const controller = new AbortController()
  const r = await fetch(`${S.base}/api/home/events`, { signal: controller.signal })
  assert.equal(r.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  const reader = r.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const readUntil = async (re) => {
    while (!re.test(text)) {
      const { value, done } = await reader.read()
      if (done) throw new Error(`stream ended before ${re}`)
      text += decoder.decode(value, { stream: true })
    }
  }
  try {
    await readUntil(/event: snapshot\ndata: .*\n\n/)
    assert.ok(text.indexOf('event: snapshot') < (text.indexOf('event: entity') + 1 || Infinity))
    fake.setState('light.bedroom_lamp', 'on', { brightness: 120 })
    await readUntil(/event: entity\ndata: .*light\.bedroom_lamp.*\n\n/)
    const entity = JSON.parse(text.match(/event: entity\ndata: (.*)\n\n/)[1])
    assert.equal(entity.entity.state, 'on')
    assert.equal(entity.entity.attrs.brightness, 120)
    assert.equal(entity.type, undefined)
    await readUntil(/: ping\n\n/)
  } finally {
    controller.abort()
    fake.setState('light.bedroom_lamp', 'off', { brightness: null })
  }
})

// A stand-in service, to watch what the adapter does with it.
async function withStub(fn) {
  const listeners = new Set()
  const calls = []
  const stub = {
    listeners,
    calls,
    status: () => ({ configured: true, connected: true, haVersion: 'x', error: null }),
    snapshot: async () => ({ areas: [], entities: [], scenes: [], media: [], automations: [], nextAlarm: null, health: {}, generatedAt: 'now' }),
    offs: 0,
    onEvent: (f) => { listeners.add(f); return () => { stub.offs += 1; listeners.delete(f) } },
    callService: async (input, ctx) => { calls.push(['call', input, ctx]); return { ok: true } },
    upsertAutomation: async (input, ctx) => { calls.push(['upsert', input, ctx]); return { ok: true, id: 'x', created: true } },
    deleteAutomation: async (id, ctx) => { calls.push(['delete', id, ctx]); return { ok: true, id } },
    runAutomation: async (id, action, ctx) => { calls.push([action, id, ctx]); return { ok: true, id } },
  }
  const handler = createHomeHttpHandler({ service: stub, configured: () => true, heartbeatMs: 20, context: (req) => ({ actor: OWNER_ACTOR, channel: 'web', auth: req.headers['x-auth'] || 'session' }) })
  const server = createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); await handler(req, res, url, url.pathname) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await fn({ stub, base: `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}` })
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

test('GET /events: a client that hangs up lets go of its listener and heartbeat', async () => {
  await withStub(async ({ stub, base }) => {
    const controller = new AbortController()
    const r = await fetch(`${base}/api/home/events`, { signal: controller.signal })
    const reader = r.body.getReader()
    let text = ''
    while (!/event: snapshot/.test(text)) text += new TextDecoder().decode((await reader.read()).value)
    assert.equal(stub.listeners.size, 1)
    controller.abort()
    await waitFor(() => stub.listeners.size === 0, { what: 'listener released' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(stub.offs, 1, 'released once')
    // Nothing is written to the closed stream: an event after the hang-up reaches no one.
    for (const f of [...stub.listeners]) f({ type: 'health', health: {} })
  })
})

test('every write carries the caller’s context to the service, for its audit', async () => {
  await withStub(async ({ stub, base }) => {
    const post = (path, method, body?) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-auth': 'bearer' }, body: body ? JSON.stringify(body) : undefined })
    await post('/api/home/call', 'POST', { domain: 'light', service: 'turn_on' })
    await post('/api/home/automations/new', 'PUT', { config: { alias: 'x' } })
    await post('/api/home/automations/a1/trigger', 'POST')
    await post('/api/home/automations/a1', 'DELETE')
    assert.deepEqual(stub.calls.map(([what, , ctx]) => [what, ctx]), [
      ['call', { actor: OWNER_ACTOR, channel: 'web', auth: 'bearer' }],
      ['upsert', { actor: OWNER_ACTOR, channel: 'web', auth: 'bearer' }],
      ['trigger', { actor: OWNER_ACTOR, channel: 'web', auth: 'bearer' }],
      ['delete', { actor: OWNER_ACTOR, channel: 'web', auth: 'bearer' }],
    ])
  })
})
