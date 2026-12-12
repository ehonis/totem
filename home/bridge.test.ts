// Run with: node --test home/bridge.test.ts
//
// Home against a real bridge.ts and the real gateway: off until Home Assistant is
// set up (routes 404, no totem_home_* on /mcp, no home__* in the gateway), then on
// after a save in Settings, with the token kept out of every answer and out of
// data/integrations.json. HA is home/testing/fake-ha.ts.
//
// The bridge runs from a shadow checkout (a temp dir of symlinks to this repo with
// its own empty data/), on its own port, with no scheduler, and is stopped at the end.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeHa, waitFor } from './testing/fake-ha.ts'
import WebSocket from 'ws'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const SECRET = 'home-bridge-test-secret'

const freePort = () => new Promise((resolve) => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => { const { port } = server.address() as import('node:net').AddressInfo; server.close(() => resolve(port)) })
})

const B: Record<string, any> = {}
const headers = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }
const api = async (path, { method = 'GET', body }: { method?: string; body?: any; auth?: string } = {}) => {
  const r = await fetch(`${B.base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  return { status: r.status, text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
}
let rpc = 0
const mcp = async (method, params = {}) => (await (await fetch(`${B.base}/mcp`, {
  method: 'POST',
  headers: { ...headers, accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method, params }),
})).json() as any).result

const stub = (name) => ({
  async start() {},
  async listTools() { return [{ name, description: name, inputSchema: { type: 'object' } }] },
  async callTool() { return { content: [] } },
  close() {},
})

/** The gateway's tool names, built fresh against the bridge as an agent CLI would start it. */
async function gatewayTools() {
  const gateway = new B.Gateway({ servers: {} }, {
    taskClient: stub('get_tasks'), goalClient: stub('get_goals'), listClient: stub('get_lists'), recClient: stub('list'),
  })
  try {
    await gateway.connectAll()
    return gateway.tools.map((t) => t.name)
  } finally {
    gateway.closeAll()
  }
}

/** Start the bridge on `port`: 'listening' once it says it listens there, 'lost' if another process had the port. */
async function startBridge(root, port) {
  let output = ''
  const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: join(root, 'user-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => { output += d })
  child.stderr.on('data', (d) => { output += d })
  B.output = () => output
  B.stop = () => new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
    child.kill('SIGTERM')
    setTimeout(() => { child.kill('SIGKILL'); resolve() }, 3000)
  })
  const deadline = Date.now() + 30_000
  while (!output.includes(`HTTP bridge listening on :${port} `)) {
    if (child.exitCode !== null) {
      if (output.includes('EADDRINUSE')) return 'lost'
      throw new Error(`bridge exited early:\n${output}`)
    }
    if (Date.now() > deadline) throw new Error(`bridge never listened:\n${output}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return 'listening'
}

before(async () => {
  B.fake = await startFakeHa()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-home-bridge-')))
  for (const entry of readdirSync(REPO)) {
    if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
    symlinkSync(join(REPO, entry), join(root, entry))
  }
  B.root = root
  mkdirSync(join(root, 'data'))
  mkdirSync(join(root, 'user-home'))
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  // freePort() closes the port it found and the bridge binds it seconds later, so on a busy
  // runner another test's server can take it in between; a bare connect then reached that
  // server, and the first status read got its non-JSON answer (#433). So wait for this
  // bridge's own "listening" line, which only its listen callback writes, and if it lost the
  // port (it exits with EADDRINUSE), start it again on another.
  let port
  for (let attempt = 1; ; attempt += 1) {
    port = await freePort()
    if (await startBridge(root, port) === 'listening') break
    if (attempt === 5) throw new Error(`bridge lost its port five times:\n${B.output()}`)
  }
  B.base = `http://127.0.0.1:${port}`
  // The gateway, pointed at this bridge.
  process.env.BRIDGE_SECRET = SECRET
  process.env.BRIDGE_PORT = String(port)
  process.env.GATEWAY_OAUTH_DIR = join(root, 'user-home', 'oauth')
  delete process.env.TOTEM_BROWSER_TOKEN
  B.Gateway = (await import('../mcp-gateway.ts')).Gateway
})

after(async () => {
  await B.stop?.()
  await B.fake?.close()
  if (B.root) rmSync(B.root, { recursive: true, force: true })
})

test('off until Home Assistant is set up, then on, and the token never comes back', { timeout: 60_000 }, async () => {
  // ---- Off --------------------------------------------------------------------
  assert.deepEqual((await api('/api/home/status')).json, { configured: false, connected: false, haVersion: null, error: null })
  for (const path of ['/api/home/snapshot', '/api/home/automations', '/api/home/events']) {
    assert.equal((await api(path)).status, 404, path)
  }
  assert.equal((await api('/api/home/call', { method: 'POST', body: { domain: 'light', service: 'turn_on' } })).status, 404)
  let listed = (await mcp('tools/list')).tools.map((t) => t.name)
  assert.equal(listed.some((n) => n.startsWith('totem_home_')), false, 'no home tools on /mcp while off')
  const refused = await mcp('tools/call', { name: 'totem_home_get_state', arguments: { entityId: 'light.desk_lamp' } })
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /Unknown tool/)
  assert.equal((await gatewayTools()).some((n) => n.startsWith('home__')), false, 'no home__* in the gateway while off')
  const home = (await api('/api/integrations')).json.integrations.find((i) => i.id === 'home')
  assert.equal(home.configured, false)
  assert.deepEqual(home.fields.map((f) => [f.name, f.secret, f.source]), [
    ['HA_URL', false, null], ['HA_TOKEN', true, null], ['HOME_SATELLITE_ENTITY', false, null], ['HOME_SPEAKER_ENTITY', false, null],
    ['HOME_VOICE_TOKEN', true, null], ['HOME_VOICE_LLM_URL', false, null], ['HOME_VOICE_LLM_KEY', true, null], ['HOME_VOICE_MODEL', false, null], ['HOME_VOICE_FALLBACK_MODEL', false, null],
    ['HOME_WEATHER_ENTITY', false, null], ['HOME_VOICE_TIMER_ENTITY', false, null], ['HOME_VOICE_T3_ENVIRONMENT', false, null],
    ['HOME_MA_PLAYER_ENTITY', false, null], ['HOME_ALARM_TONE_MEDIA', false, null], ['HOME_BEDTIME_CHECK', false, null],
    ['HOME_SATELLITE_HOST', false, null], ['HOME_SATELLITE_KEY', true, null], ['HOME_RINGER_URL', false, null],
  ])

  // ---- Set up in Settings ------------------------------------------------------------
  const saved = await api('/api/integrations', { method: 'PUT', body: { values: { HA_URL: B.fake.url, HA_TOKEN: B.fake.token } } })
  assert.equal(saved.status, 200)
  assert.equal(saved.text.includes(B.fake.token), false, 'the save answers with the token masked')
  await waitFor(async () => (await api('/api/home/status')).json.connected, { timeoutMs: 10_000, what: 'bridge connected to HA' })
  const status = (await api('/api/home/status')).json
  assert.deepEqual(status, { configured: true, connected: true, haVersion: B.fake.version, error: null })
  const snap = await api('/api/home/snapshot')
  assert.equal(snap.status, 200)
  assert.ok(snap.json.entities.some((e) => e.id === 'light.bedroom_lamp'))
  assert.equal((await api('/api/home/call', { method: 'POST', body: { domain: 'homeassistant', service: 'restart' } })).status, 400)

  listed = (await mcp('tools/list')).tools.map((t) => t.name)
  assert.deepEqual(listed.filter((n) => n.startsWith('totem_home_')).sort(), [
    'totem_home_brown_noise', 'totem_home_call_service', 'totem_home_delete_alarm', 'totem_home_get_state', 'totem_home_list_alarms', 'totem_home_list_automations',
    'totem_home_list_entities', 'totem_home_set_alarm', 'totem_home_set_automation_enabled', 'totem_home_upsert_automation',
  ])
  const state = await mcp('tools/call', { name: 'totem_home_get_state', arguments: { entityId: 'light.desk_lamp' } })
  assert.equal(state.structuredContent.entity.state, 'on')
  assert.deepEqual((await gatewayTools()).filter((n) => n.startsWith('home__')).sort(), [
    'home__brown_noise', 'home__call_service', 'home__delete_alarm', 'home__get_state', 'home__list_alarms', 'home__list_automations',
    'home__list_entities', 'home__set_alarm', 'home__set_automation_enabled', 'home__upsert_automation',
  ])
  // Alarms: the routes, compiled into HA, and the backup's tone answers only a signed URL, before the gate.
  const alarm = await api('/api/home/alarms', { method: 'POST', body: { id: 'bridge_test', time: '07:00', days: ['mon'] } })
  assert.equal(alarm.status, 200, alarm.text)
  assert.equal(alarm.json.alarm.id, 'bridge_test')
  assert.equal(alarm.json.synced, true)
  assert.ok(B.fake.automationConfigs.has('totem_alarm_bridge_test'))
  assert.equal((await api('/api/home/alarms', { method: 'POST', body: { id: 'bridge_test', time: '08:00', days: ['mon'] } })).status, 409)
  assert.equal((await api('/api/home/alarms/bridge_test', { method: 'PUT', body: { triggers: [] } })).status, 400)
  assert.equal((await api('/api/home/snapshot')).json.nextAlarm.id, 'bridge_test')
  // A settings save that changes what the compiled alarm names rewrites it in HA at once.
  const toneOf = () => B.fake.automationConfigs.get('totem_alarm_bridge_test').actions[0].data.variables.tone_media
  assert.equal((await api('/api/integrations', { method: 'PUT', body: { values: { HOME_ALARM_TONE_MEDIA: 'media-source://media_source/local/other/tone.flac' } } })).status, 200)
  await waitFor(() => toneOf() === 'media-source://media_source/local/other/tone.flac', { what: 'the alarm re-synced with the new tone' })
  assert.equal((await fetch(`${B.base}/api/home/alarms/ringer-tone.wav`)).status, 404, 'no signature: not found, not a sign-in page')
  assert.equal((await fetch(`${B.base}/api/home/alarms`)).status, 401, 'the alarm routes are behind the gate')
  assert.equal((await api('/api/home/alarms/bridge_test', { method: 'DELETE' })).status, 200)
  assert.ok(!B.fake.automationConfigs.has('totem_alarm_bridge_test'))

  // ---- Where the token is, and is not --------------------------------------------------
  const integrations = await api('/api/integrations')
  assert.equal(integrations.text.includes(B.fake.token), false)
  assert.equal(integrations.json.integrations.find((i) => i.id === 'home').configured, true)
  const file = join(B.root, 'data', 'home-tokens.json')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).keys.HA_TOKEN, B.fake.token)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  let shared = ''
  try { shared = readFileSync(join(B.root, 'data', 'integrations.json'), 'utf8') } catch {}
  assert.equal(shared.includes(B.fake.token), false, 'not in the store whose values enter the environment')
  assert.equal(B.output().includes(B.fake.token), false, 'not in the bridge’s log')
  for (const path of ['/api/home/snapshot', '/api/home/automations', '/api/sources']) {
    assert.equal((await api(path)).text.includes(B.fake.token), false, path)
  }

  // ---- The desktop's Voice test: its socket is behind the gate, and a run goes through to HA ----
  const wsUrl = `${B.base.replace('http', 'ws')}/api/home/voice-test/ws`
  const refusedUpgrade = await new Promise((resolve) => {
    const ws = new WebSocket(wsUrl, ['totem.voicetest.v1'])
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode))
    ws.once('open', () => { ws.close(); resolve('open') })
    ws.once('error', () => {})
  })
  assert.equal(refusedUpgrade, 401, 'no session and no bearer: refused')
  // The bearer alone (every agent holds it) opens the socket but never starts a run: Assist
  // acts on whatever HA exposes, more than Totem's allowlist lets through.
  const vt = new WebSocket(wsUrl, ['totem.voicetest.v1', `totem.bearer.${Buffer.from(SECRET).toString('base64url')}`])
  const vtGot = []
  vt.on('message', (d) => vtGot.push(JSON.parse(String(d))))
  await new Promise((resolve, reject) => { vt.once('open', resolve); vt.once('error', reject) })
  try {
    const ready = await waitFor(() => vtGot.find((m) => m.t === 'ready'), { timeoutMs: 10_000, what: 'ready' })
    assert.equal(ready.run, false)
    const runsBefore = B.fake.commands.filter((c) => c.type === 'assist_pipeline/run').length
    vt.send(JSON.stringify({ t: 'start', id: 'agent-turn', pipeline: 'pl_totem', mode: 'ptt' }))
    vt.send(Buffer.alloc(3200))
    vt.send(JSON.stringify({ t: 'end' }))
    const refused = await waitFor(() => vtGot.find((m) => m.t === 'error'), { timeoutMs: 10_000, what: 'the bearer refused a run' })
    assert.equal(refused.code, 'APPROVAL_NEEDS_OWNER')
    assert.equal(refused.id, 'agent-turn')
    assert.equal(B.fake.commands.filter((c) => c.type === 'assist_pipeline/run').length, runsBefore, 'nothing reached Assist')
    assert.equal(JSON.stringify(vtGot).includes(B.fake.token), false)
  } finally {
    vt.close()
  }
  // The owner, signed in (a session made from this bridge's one-time setup link): a run goes
  // through the real approve, reaches HA, and its answer is fetched through Totem.
  const setupToken = await waitFor(() => /setup\?token=([A-Za-z0-9_-]+)/.exec(B.output())?.[1], { timeoutMs: 10_000, what: 'the setup link' })
  const setup = await fetch(`${B.base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json', origin: B.base }, body: JSON.stringify({ token: setupToken, password: 'home-bridge-test-password-1' }) })
  assert.equal(setup.status, 200, await setup.clone().text())
  const cookie = setup.headers.get('set-cookie').split(';')[0]
  const owner = new WebSocket(wsUrl, ['totem.voicetest.v1'], { headers: { cookie, origin: B.base } })
  const ownerGot = []
  const ownerRaw = []
  owner.on('message', (d) => { ownerRaw.push(String(d)); ownerGot.push(JSON.parse(String(d))) })
  await new Promise((resolve, reject) => { owner.once('open', resolve); owner.once('error', reject) })
  try {
    assert.equal((await waitFor(() => ownerGot.find((m) => m.t === 'ready'), { timeoutMs: 10_000, what: 'ready' })).run, true)
    owner.send(JSON.stringify({ t: 'start', id: 'owner-turn', pipeline: 'pl_totem', mode: 'ptt' }))
    owner.send(Buffer.alloc(3200))
    owner.send(JSON.stringify({ t: 'end' }))
    const done = await waitFor(() => ownerGot.find((m) => m.t === 'done'), { timeoutMs: 10_000, what: 'the owner\'s run' })
    assert.equal(done.id, 'owner-turn')
    assert.equal(done.summary.heard, 'turn off the lights')
    const audioId = ownerGot.find((m) => m.event?.type === 'tts-end').event.data.audioId
    assert.equal((await fetch(`${B.base}/api/home/voice-test/audio/${audioId}`, { headers })).status, 200)
    assert.equal((await fetch(`${B.base}/api/home/voice-test/audio/${audioId}`)).status, 401, 'the answer is behind the gate')
    const joined = ownerRaw.join('\n')
    assert.equal(joined.includes(B.fake.token), false, 'no HA token in a real run')
    assert.equal(joined.includes('tts_proxy'), false, 'no HA file address in a real run')
  } finally {
    owner.close()
  }

  const info = await api('/api/home/voice-test')
  assert.equal(info.status, 200)
  assert.equal(info.json.defaultPipeline, 'pl_totem')
  assert.equal(info.text.includes(B.fake.token), false)
  assert.equal((await fetch(`${B.base}/api/home/voice-test`)).status, 401, 'the routes are behind the gate')

  // ---- Writes: audited once; deleting is the owner's ------------------------------------------
  assert.equal((await api('/api/home/call', { method: 'POST', body: { domain: 'light', service: 'turn_on', target: { entity_id: 'light.kitchen' } } })).status, 200)
  await mcp('tools/call', { name: 'totem_home_call_service', arguments: { domain: 'light', service: 'turn_off', target: { entity_id: 'light.kitchen' } } })
  // The action log is appended to after the answer; wait for both lines.
  const homeLines = () => readFileSync(join(B.root, 'data', 'action-log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((e) => e.action === 'home.call_service' && e.status === 'ok')
  const logged = await waitFor(() => { const l = homeLines(); return l.length >= 2 && l }, { timeoutMs: 10_000, what: 'two home.call_service lines' })
  assert.deepEqual(logged.map((e) => [e.target, e.channel]), [['light.turn_on', 'web'], ['light.turn_off', 'mcp']])
  // The refused restart earlier is one line too, as denied.
  assert.ok(readFileSync(join(B.root, 'data', 'action-log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .some((e) => e.action === 'home.call_service' && e.target === 'homeassistant.restart' && e.status === 'denied'))
  const del = await api('/api/home/automations/1700000000001', { method: 'DELETE' })
  assert.equal(del.status, 403)
  assert.equal(del.json.error.code, 'APPROVAL_NEEDS_OWNER')
  assert.ok(B.fake.automationConfigs.has('1700000000001'), 'the bearer alone deleted nothing')

  // ---- A new URL without a token: the token never goes there --------------------------------
  const seen = []
  const capture = createHttpServer((req, res) => { seen.push(req.headers.authorization || ''); res.writeHead(200, { 'content-type': 'application/json' }); res.end('[]') })
  await new Promise<void>((resolve) => capture.listen(0, '127.0.0.1', resolve))
  try {
    const moved = await api('/api/integrations', { method: 'PUT', body: { values: { HA_URL: `http://127.0.0.1:${(capture.address() as import('node:net').AddressInfo).port}` } } })
    assert.equal(moved.status, 200)
    assert.match(moved.json.notice, /token was removed/)
    // The owner hears of it, by host, before pasting a token anywhere.
    const notices = await waitFor(async () => {
      const items = (await api('/api/notifications')).json?.items || []
      return items.filter((n) => n.category === 'home.settings').length ? items : null
    }, { timeoutMs: 10_000, what: 'URL-change notice' })
    assert.ok(notices.some((n) => n.title === `Home Assistant URL changed to 127.0.0.1:${(capture.address() as import('node:net').AddressInfo).port}; token cleared`))
    assert.equal(moved.json.integrations.find((i) => i.id === 'home').fields.find((f) => f.name === 'HA_TOKEN').source, null)
    assert.equal((await api('/api/home/snapshot')).status, 404, 'off: no token')
    await api('/api/home/call', { method: 'POST', body: { domain: 'light', service: 'turn_on' } })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(seen.some((h) => h.includes(B.fake.token)), false, 'the listener never saw the token')
    assert.equal((await mcp('tools/list')).tools.some((t) => t.name.startsWith('totem_home_')), false)
    // A URL that is not one is refused; removing the URL says so, not "changed".
    assert.equal((await api('/api/integrations', { method: 'PUT', body: { values: { HA_URL: 'not a url' } } })).status, 400)
    await api('/api/integrations', { method: 'PUT', body: { values: { HA_URL: B.fake.url, HA_TOKEN: B.fake.token } } })
    const removed = await api('/api/integrations', { method: 'PUT', body: { values: { HA_URL: null } } })
    assert.match(removed.json.notice, /was removed/)
    await waitFor(async () => ((await api('/api/notifications')).json?.items || []).some((n) => n.title === 'Home Assistant URL removed; token cleared'), { timeoutMs: 10_000, what: 'removed notice' })
  } finally {
    capture.closeAllConnections()
    await new Promise((resolve) => capture.close(resolve))
  }
})
