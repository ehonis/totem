// Run with: node --test home/client.test.ts
// The HA client against home/testing/fake-ha.ts: connect and auth, a refused
// token, reconnect with resubscribe, and the settings read on every call.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeClient, HOME_SOURCE } from './client.ts'
import { fakeError, startFakeHa, waitFor } from './testing/fake-ha.ts'

let fake
before(async () => { fake = await startFakeHa() })
after(async () => { await fake.close() })

function fakeRuns() {
  const runs = []
  return {
    runs,
    track: async (source, fn) => {
      try { const out = await fn(); runs.push({ source, ok: true }); return out } catch (e) { runs.push({ source, ok: false, error: e.message }); throw e }
    },
    record: (run) => { runs.push({ ...run, call: true }) },
    connects: () => runs.filter((r) => !r.call).length,
  }
}

const clientFor = (over = {}) => createHomeClient({
  url: () => fake.url,
  token: () => fake.token,
  backoff: { min: 20, max: 80 },
  pingEveryMs: 0,
  ...over,
})

test('connects, authenticates and answers commands; one source run per connect', async () => {
  const runs = fakeRuns()
  const client = clientFor({ runs })
  try {
    assert.deepEqual(client.status(), { configured: true, connected: false, stale: false, haVersion: null, error: null })
    const states = await client.command('get_states')
    assert.ok(states.some((s) => s.entity_id === 'light.bedroom_lamp'))
    assert.deepEqual(client.status(), { configured: true, connected: true, stale: false, haVersion: fake.version, error: null })
    await client.command('config/area_registry/list')
    assert.deepEqual(runs.runs, [{ source: HOME_SOURCE, ok: true }])
    assert.equal(fake.connections(), 1)
  } finally {
    client.close()
  }
})

test('a WS command HA does not know is an error with HA’s reason, recorded as no source fault', async () => {
  const runs = fakeRuns()
  const client = clientFor({ runs })
  try {
    await assert.rejects(client.command('nope/x'), (e: any) => e.code === 'unknown_command' && e.status === 400)
    assert.equal(runs.runs.filter((r) => !r.ok).length, 0)
  } finally {
    client.close()
  }
})

test('a refused token fails, is recorded, and is not sent again until it changes', async () => {
  const runs = fakeRuns()
  let token = 'wrong-token'
  const client = clientFor({ runs, token: () => token })
  try {
    await assert.rejects(client.connect(), (e: any) => e.code === 'bad_token' && /refused the token/.test(e.message))
    assert.equal(runs.runs.at(-1).ok, false)
    const attempts = fake.requests.length + fake.commands.length
    const before = runs.runs.length
    await assert.rejects(client.connect(), (e: any) => e.code === 'bad_token' && /Not sent again/.test(e.message))
    assert.equal(runs.runs.length, before, 'a refused token is not tried again')
    assert.equal(fake.requests.length + fake.commands.length, attempts)
    assert.equal(client.status().connected, false)
    assert.match(client.status().error, /refused the token/)
    token = fake.token
    await client.connect()
    assert.equal(client.status().connected, true)
  } finally {
    client.close()
  }
})

test('after HA drops the socket the client reconnects, subscribes again and reports it', async () => {
  const client = clientFor()
  const seen = []
  const lifecycle = []
  client.on((ev) => lifecycle.push(ev.type))
  try {
    await client.subscribe('state_changed', (event) => seen.push(event.data.entity_id))
    fake.setState('light.desk_lamp', 'off')
    await waitFor(() => seen.includes('light.desk_lamp'), { what: 'first event' })
    fake.dropConnections()
    await waitFor(() => lifecycle.includes('reconnected'), { what: 'reconnect' })
    await waitFor(() => fake.subscriptions().some((s) => s.eventType === 'state_changed'), { what: 'resubscribe' })
    fake.setState('light.kitchen', 'on')
    await waitFor(() => seen.includes('light.kitchen'), { what: 'event after reconnect' })
    assert.deepEqual(lifecycle.slice(0, 3), ['connected', 'disconnected', 'reconnected'])
  } finally {
    client.close()
  }
})

test('while a retry is scheduled a call fails at once instead of dialling again', async () => {
  let base = 'http://127.0.0.1:1'
  const runs = fakeRuns()
  const client = clientFor({ runs, url: () => base, backoff: { min: 60_000, max: 60_000 } })
  try {
    await assert.rejects(client.connect(), (e: any) => e.code === 'unreachable')
    assert.equal(runs.connects(), 1)
    await assert.rejects(client.command('get_states'), (e: any) => e.code === 'not_connected')
    await assert.rejects(client.command('get_states'), (e: any) => e.code === 'not_connected')
    assert.equal(runs.connects(), 1, 'no new connect while the retry waits')
    assert.equal(runs.runs.filter((r) => r.call && r.ok === false).length, 2, 'each failed call is a failed run')
    // A new URL (a settings save) resets and dials straight away.
    base = fake.url
    client.reset()
    await client.connect()
    assert.equal(client.status().connected, true)
  } finally {
    client.close()
  }
})

test('a changed URL or token drops the open socket and the next call uses the new one', async () => {
  const second = await startFakeHa({ token: 'second-fake-token' })
  let target = { url: fake.url, token: fake.token }
  const client = clientFor({ url: () => target.url, token: () => target.token })
  try {
    // The fake is shared: an earlier test's closed sockets can still be on their way out.
    await waitFor(() => fake.connections() === 0, { what: 'earlier sockets closed' })
    await client.command('get_states')
    assert.equal(fake.connections(), 1)
    target = { url: second.url, token: second.token }
    await client.command('get_states')
    await waitFor(() => fake.connections() === 0, { what: 'old socket closed' })
    assert.equal(second.connections(), 1)
  } finally {
    client.close()
    await second.close()
  }
})

test('unconfigured: nothing is dialled and calls say so', async () => {
  const runs = fakeRuns()
  const client = createHomeClient({ url: () => '', token: () => '', runs })
  assert.equal(client.configured(), false)
  await assert.rejects(client.connect(), (e: any) => e.code === 'not_configured')
  await assert.rejects(client.states(), (e: any) => e.code === 'not_configured')
  assert.equal(client.status().configured, false)
  assert.equal(runs.runs.filter((r) => r.ok === true).length, 0)
})

test('REST: states, service calls and HA’s errors with their status', async () => {
  const client = clientFor()
  const states = await client.states()
  assert.ok(states.length > 5)
  const changed = await client.callService('light', 'turn_on', { entity_id: 'light.kitchen' })
  assert.equal(changed[0].state, 'on')
  await assert.rejects(client.automationConfig.get('missing_one'), (e: any) => e.status === 404)
  await assert.rejects(client.callService('light', 'nonexistent', {}), (e: any) => e.status === 400)
  await assert.rejects(client.automationConfig.get('../etc'), (e: any) => e.status === 400)
  const bad = clientFor({ token: () => 'wrong' })
  await assert.rejects(bad.states(), (e: any) => e.code === 'bad_token' && e.status === 502)
})

test('settings removed or changed during the handshake: the new socket is closed, not kept', async () => {
  let tok = fake.token
  const client = clientFor({ token: () => tok })
  fake.authDelayMs = 150
  try {
    const pending = client.connect()
    setTimeout(() => { tok = '' }, 30)
    await assert.rejects(pending, (e: any) => e.code === 'not_configured')
    await waitFor(() => fake.connections() === 0, { what: 'socket closed' })
    assert.equal(client.status().connected, false)
    // Changed rather than removed: refused as stale, and the next call opens one with the new value.
    tok = fake.token
    let other = fake.token
    const moving = createHomeClient({ url: () => fake.url, token: () => other, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
    const p2 = moving.connect()
    setTimeout(() => { other = `${fake.token}-changed` }, 30)
    await assert.rejects(p2, (e: any) => e.code === 'closed' && /changed while connecting/.test(e.message))
    await waitFor(() => fake.connections() === 0, { what: 'stale socket closed' })
    moving.close()
  } finally {
    fake.authDelayMs = 0
    client.close()
  }
})

test('a token refused over REST is not sent again over REST', async () => {
  const client = clientFor()
  fake.rejectAuth = true
  try {
    await assert.rejects(client.states(), (e: any) => e.code === 'bad_token')
    const sent = fake.requests.length
    await assert.rejects(client.callService('light', 'turn_on', { entity_id: 'light.kitchen' }), (e: any) => e.code === 'bad_token' && /Not sent again/.test(e.message))
    await assert.rejects(client.states(), (e: any) => e.code === 'bad_token')
    assert.equal(fake.requests.length, sent, 'nothing more reached HA')
    // A settings save (reset) tries once more.
    fake.rejectAuth = false
    client.reset()
    assert.ok((await client.states()).length > 0)
  } finally {
    fake.rejectAuth = false
    client.close()
  }
})

test('a 200 that is not JSON is not taken for HA’s answer', async () => {
  const client = createHomeClient({
    url: () => 'http://ha.invalid:8123', token: () => 'tok-abc',
    fetch: async () => new Response('<html>captive portal</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  })
  await assert.rejects(client.states(), (e: any) => e.code === 'not_json' && e.status === 502)
})

test('an answer carrying the token it was sent with is scrubbed even after the token changed', async () => {
  let tok = 'first-token-value-abc'
  const client = createHomeClient({
    url: () => 'http://ha.invalid:8123', token: () => tok,
    fetch: async (_url, init) => {
      const sent = (init.headers as Record<string, string>).authorization.slice('Bearer '.length)
      tok = 'second-token-value-xyz' // the setting moves while the call is out
      return new Response(JSON.stringify({ message: `bad request with ${sent}` }), { status: 400, headers: { 'content-type': 'application/json' } })
    },
  })
  await assert.rejects(client.states(), (e: any) => !e.message.includes('first-token-value-abc') && /\[redacted\]/.test(e.message))
})

test('a subscribe refused on a live socket drops it, so the reconnect subscribes again and says so', async () => {
  const fake = await startFakeHa()
  const events = []
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 10, max: 40 }, pingEveryMs: 0 })
  client.on((e) => events.push(e.type))
  try {
    await client.connect()
    let refusals = 0
    fake.onCommand('subscribe_events', (msg, ws) => {
      if (msg.event_type === 'totem_alarm_ringing' && refusals++ === 0) throw fakeError('home_assistant_error', 'not now')
      ws.subs.set(msg.id, msg.event_type ?? null)
      return null
    })
    const heard = []
    await client.subscribe('totem_alarm_ringing', (e) => heard.push(e.data))
    await waitFor(() => events.includes('reconnected'), { what: 'the reconnect' })
    await waitFor(() => fake.subscriptions().some((s) => s.eventType === 'totem_alarm_ringing'), { what: 'the resubscription' })
    fake.fireEvent('totem_alarm_ringing', { alarm_id: 'a' })
    await waitFor(() => heard.length === 1, { what: 'the event' })
    assert.deepEqual(events, ['connected', 'disconnected', 'reconnected'])
  } finally {
    client.close()
    await fake.close()
  }
})
