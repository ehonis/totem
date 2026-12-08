// Run with: node --test home/voice-test.test.ts
// The desktop's Voice test (home/voice-test.ts, home/voice-test-http.ts): HA's pipeline
// events turned into stages and times, the run proxied over the HA client's socket
// (audio in binary frames with HA's handler id), the answer's audio and the brown noise
// fetched through Totem, and the HA token in nothing the browser receives. HA is
// home/testing/fake-ha.ts; every fetch and socket is held to it (no network).
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import WebSocket from 'ws'
import { createHomeClient } from './client.ts'
import { agentOf, createVoiceTest, haTime, publicEvent, timeline, ttsPath } from './voice-test.ts'
import { attachVoiceTestSocket, createVoiceTestHttpHandler, VOICE_TEST_SUBPROTOCOL } from './voice-test-http.ts'
import { fakeError, startFakeHa, waitFor } from './testing/fake-ha.ts'

const SECRET = 'voice-test-bridge-secret'
const APPROVAL_CODE = 'approval-code-for-tests'

// ---- pure ------------------------------------------------------------------------

test('haTime reads HA timestamps (microseconds, an offset) to the millisecond', () => {
  assert.equal(haTime('2026-11-29T10:00:00.123456+00:00'), Date.parse('2026-11-29T10:00:00.123Z'))
  assert.equal(haTime('2026-11-29T10:00:00+01:00'), Date.parse('2026-11-29T09:00:00.000Z'))
  assert.equal(haTime('2026-11-29T10:00:00.5Z'), Date.parse('2026-11-29T10:00:00.500Z'))
  assert.equal(haTime('yesterday'), null)
  assert.equal(haTime(null), null)
})

test('ttsPath keeps only a tts_proxy file on HA itself', () => {
  const base = 'http://ha.example:8123'
  assert.equal(ttsPath('/api/tts_proxy/abc_DEF-1.mp3', base), '/api/tts_proxy/abc_DEF-1.mp3')
  assert.equal(ttsPath('http://ha.example:8123/api/tts_proxy/abc.mp3', base), '/api/tts_proxy/abc.mp3')
  assert.equal(ttsPath('http://elsewhere.example/api/tts_proxy/abc.mp3', base), null)
  assert.equal(ttsPath('/api/states', base), null)
  assert.equal(ttsPath('/api/tts_proxy/../states', base), null)
  assert.equal(ttsPath('/api/tts_proxy/..', base), null)
  assert.equal(ttsPath('/api/tts_proxy/.hidden', base), null)
  assert.equal(ttsPath('//elsewhere.example/api/tts_proxy/a.mp3', base), null)
  assert.equal(ttsPath(null, base), null)
})

test('agentOf: local intents, the Totem lane, HA\'s own agent, anything else by name', () => {
  assert.equal(agentOf({ engine: 'conversation.totem', processedLocally: true }).kind, 'local')
  assert.equal(agentOf({ engine: 'conversation.totem', processedLocally: true }).label, 'Home Assistant (local intent)')
  assert.deepEqual(agentOf({ engine: 'conversation.totem', processedLocally: false }), { kind: 'totem', label: 'Totem voice lane', engine: 'conversation.totem' })
  assert.equal(agentOf({ engine: 'conversation.home_assistant' }).label, 'Home Assistant')
  assert.equal(agentOf({ engine: 'conversation.house_brain' }, [{ id: 'conversation.house_brain', name: 'Totem (work)' }]).kind, 'totem')
  assert.deepEqual(agentOf({ engine: 'conversation.openai' }, [{ id: 'conversation.openai', name: 'ChatGPT' }]), { kind: 'other', label: 'ChatGPT', engine: 'conversation.openai' })
})

test('publicEvent passes only the fields the overlay shows, scrubbed, the TTS file swapped for an id', () => {
  const scrub = (t) => t.split('SECRET').join('[redacted]')
  const tts = publicEvent({ type: 'tts-end', data: { tts_output: { url: '/api/tts_proxy/tok.mp3', token: 'tok.mp3', media_id: 'media-source://tts/x', mime_type: 'audio/mpeg' } } }, { audioId: 'id-1' })
  assert.deepEqual(tts, { type: 'tts-end', data: { audioId: 'id-1', mime: 'audio/mpeg' } })
  const run = publicEvent({ type: 'run-start', data: { pipeline: 'p', language: 'en', runner_data: { stt_binary_handler_id: 3 }, tts_output: { url: '/api/tts_proxy/early.mp3' } } })
  assert.deepEqual(run, { type: 'run-start', data: { language: 'en' } })
  const err = publicEvent({ type: 'error', data: { code: 'stt-stream-failed', message: 'token SECRET refused' } }, { scrub })
  assert.deepEqual(err, { type: 'error', data: { code: 'stt-stream-failed', message: 'token [redacted] refused' } })
  const intent = publicEvent({ type: 'intent-end', data: { processed_locally: false, intent_output: { response: { speech: { plain: { speech: 'Sunny, SECRET.' } }, response_type: 'query_answer' }, conversation_id: '01ABC', continue_conversation: true } } }, { scrub })
  assert.deepEqual(intent.data, { speech: 'Sunny, [redacted].', responseType: 'query_answer', processedLocally: false, continueConversation: true, conversationId: '01ABC' })
  assert.equal(publicEvent({ type: 'intent-progress', data: { chat_log_delta: { content: 'x' } } }), null)
  assert.equal(publicEvent({ type: 'something-new' }), null)
})

test('timeline: listening ends at the release, speech to text from there, the wait he hears', () => {
  const ev = (type, at, data = {}) => ({ type, at, data })
  const events = [
    ev('run-start', 0), ev('stt-start', 10),
    ev('stt-end', 2300, { text: 'what is the weather' }),
    ev('intent-start', 2310, { engine: 'conversation.totem' }),
    ev('intent-end', 3100, { speech: 'Sunny and 20 degrees.', processedLocally: false }),
    ev('tts-start', 3105, { text: 'Sunny and 20 degrees.' }), ev('tts-end', 3400, { audioId: 'a' }), ev('run-end', 3401),
  ]
  const t = timeline(events, { speechEndAt: 2000 })
  assert.deepEqual(t.stages.map((s) => [s.key, s.ms]), [['listen', 1990], ['stt', 300], ['intent', 790], ['tts', 295]])
  assert.equal(t.responseMs, 1400)
  assert.equal(t.totalMs, 3401)
  assert.equal(t.heard, 'what is the weather')
  assert.equal(t.speech, 'Sunny and 20 degrees.')
  assert.deepEqual(t.agent, { kind: 'totem', label: 'Totem voice lane', engine: 'conversation.totem' })
  assert.equal(t.done, true)
  // HA's VAD ending the turn first wins over a later release.
  const vad = timeline([...events.slice(0, 2), ev('stt-vad-start', 300), ev('stt-vad-end', 1500), ...events.slice(2)], { speechEndAt: 2100 })
  assert.equal(vad.stages.find((s) => s.key === 'listen').ms, 1490)
  assert.equal(vad.stages.find((s) => s.key === 'stt').ms, 800)
  // A wake word run has its own stage; an error ends the run without an answer.
  const failed = timeline([ev('run-start', 0), ev('wake_word-start', 1), ev('wake_word-end', 900, { phrase: 'Hey Totem' }), ev('stt-start', 901), ev('error', 1000, { code: 'stt-no-text-recognized', message: 'No text recognized' })])
  assert.deepEqual(failed.stages.map((s) => s.key), ['wake', 'listen'])
  assert.equal(failed.wakePhrase, 'Hey Totem')
  assert.deepEqual(failed.error, { code: 'stt-no-text-recognized', message: 'No text recognized' })
  assert.equal(failed.done, true)
})

// ---- against the fake HA, through the routes and the socket ------------------------

let fake
let client
let server
let base
const calls = []
const satellite = { value: 'assist_satellite.voice_pe' }
const outsideRequests = []

before(async () => {
  fake = await startFakeHa()
  // No network: the client may reach the fake HA and nothing else.
  const guardedFetch = (url, opts) => {
    if (!String(url).startsWith(fake.url)) { outsideRequests.push(String(url)); return Promise.reject(new Error('network blocked in tests')) }
    return fetch(url, opts)
  }
  const GuardedWebSocket = class extends globalThis.WebSocket {
    constructor(url, ...rest) {
      if (!String(url).startsWith(fake.url.replace('http', 'ws'))) { outsideRequests.push(String(url)); throw new Error('network blocked in tests') }
      super(url, ...rest)
    }
  }
  client = createHomeClient({ url: () => fake.url, token: () => fake.token, fetch: guardedFetch, WebSocket: GuardedWebSocket, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  const service = {
    alarmTargets: async () => ({ satellite: 'assist_satellite.voice_pe', speaker: 'media_player.voice_pe' }),
    getState: async (id) => ({ id, name: 'Voice PE speaker' }),
    callService: async (call, ctx) => { calls.push({ call, ctx }); return { ok: true } },
  }
  const voiceTest = createVoiceTest({ client, service, satelliteEntity: () => satellite.value })
  const http = createVoiceTestHttpHandler({ voiceTest, configured: () => true, context: () => ({ actor: 'owner', channel: 'web' }) })
  server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${SECRET}`) { res.writeHead(401); return res.end() }
    const url = new URL(req.url, 'http://x')
    if (!(await http(req, res, url, url.pathname))) { res.writeHead(404); res.end() }
  })
  // A run takes a session or the approval code, as the bridge's approveRequest does.
  const approve = async (req, code) => (req.headers.cookie === 'session=ok' || code === APPROVAL_CODE ? true : { message: 'Approving needs a signed-in dashboard session or the approval code.', code: 'APPROVAL_NEEDS_OWNER' })
  attachVoiceTestSocket(server, { voiceTest, configured: () => true, secret: SECRET, authorize: (req) => req.headers.cookie === 'session=ok', approve, heartbeatMs: 60_000 })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
})

after(async () => {
  client?.close()
  server?.closeAllConnections?.()
  await new Promise((r) => server.close(r))
  await fake.close()
  assert.deepEqual(outsideRequests, [], 'nothing left the machine')
})

const bearerProtocol = `totem.bearer.${Buffer.from(SECRET).toString('base64url')}`
const get = (path) => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${SECRET}` } })

/** A socket, every message it got (raw text, for the token search), and helpers. */
async function openSocket(protocols = [VOICE_TEST_SUBPROTOCOL], headers: Record<string, string> = { cookie: 'session=ok' }) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/home/voice-test/ws`, protocols, { headers })
  const got = []
  const raw = []
  ws.on('message', (data) => { raw.push(String(data)); got.push(JSON.parse(String(data))) })
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`))) })
  const waitMsg = (pred, what) => waitFor(() => got.find(pred), { what, timeoutMs: 4000 })
  return { ws, got, raw, waitMsg, json: (m) => ws.send(JSON.stringify(m)) }
}

const pcm = (ms) => Buffer.alloc(16 * 2 * ms) // 16 kHz s16le silence

test('push-to-talk: audio goes to HA in frames with its handler id, the release ends it, the run comes back timed', async () => {
  fake.voiceScript = { heard: 'turn off the lights', speech: 'Turned off the lights.', local: true, error: null, stepMs: 20 }
  fake.audioFrames.length = 0
  const s = await openSocket()
  try {
    s.json({ t: 'start', pipeline: 'pl_totem', mode: 'ptt' })
    await s.waitMsg((m) => m.t === 'started', 'started')
    for (let i = 0; i < 5; i++) s.ws.send(pcm(100))
    await waitFor(() => fake.audioFrames.length >= 5, { what: 'audio at HA' })
    s.json({ t: 'end' })
    const done = await s.waitMsg((m) => m.t === 'done', 'done')

    const run = fake.commands.find((c) => c.type === 'assist_pipeline/run')
    assert.equal(run.start_stage, 'stt')
    assert.equal(run.end_stage, 'tts')
    assert.equal(run.pipeline, 'pl_totem')
    assert.deepEqual(run.input, { sample_rate: 16000, no_vad: true })
    const handler = fake.audioFrames[0].handlerId
    assert.ok(fake.audioFrames.every((f) => f.handlerId === handler))
    assert.deepEqual(fake.audioFrames.map((f) => f.bytes), [3200, 3200, 3200, 3200, 3200, 0], 'five chunks, then the empty frame that ends the audio')

    const types = s.got.filter((m) => m.t === 'event').map((m) => m.event.type)
    assert.deepEqual(types, ['run-start', 'stt-start', 'stt-end', 'intent-start', 'intent-end', 'tts-start', 'tts-end', 'run-end'])
    const { summary } = done
    assert.equal(summary.heard, 'turn off the lights')
    assert.equal(summary.speech, 'Turned off the lights.')
    assert.equal(summary.agent.kind, 'local')
    assert.deepEqual(summary.stages.map((st) => st.key), ['listen', 'stt', 'intent', 'tts'])
    for (const st of summary.stages) assert.ok(Number.isInteger(st.ms) && st.ms >= 0, `${st.key} has a time`)
    assert.ok(summary.stages.find((st) => st.key === 'intent').ms >= 15, 'the intent stage is HA\'s own time')
    assert.ok(summary.responseMs >= 40)

    // The answer's audio is Totem's to hand out, by its own id.
    const audioId = s.got.find((m) => m.event?.type === 'tts-end').event.data.audioId
    assert.match(audioId, /^[0-9a-f-]{36}$/)
    const audio = await get(`/api/home/voice-test/audio/${audioId}`)
    assert.equal(audio.status, 200)
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg')
    assert.deepEqual(Buffer.from(await audio.arrayBuffer()), fake.ttsAudio)
    assert.equal((await get('/api/home/voice-test/audio/00000000-0000-0000-0000-000000000000')).status, 404)
    assert.equal((await get('/api/home/voice-test/audio/..%2F..%2Fstates')).status, 404)
    assert.ok(!s.raw.join('\n').includes('tts_proxy'), 'HA\'s file address stays on the server')
  } finally {
    s.ws.close()
  }
})

test('audio and the release sent before the run has started are held for it, not dropped', async () => {
  fake.voiceScript = { heard: 'what is the weather', speech: 'Sunny.', local: false, error: null, stepMs: 0 }
  fake.audioFrames.length = 0
  const s = await openSocket()
  try {
    s.json({ t: 'start', pipeline: 'pl_totem', mode: 'ptt' })
    s.ws.send(pcm(100))
    s.ws.send(pcm(100))
    s.json({ t: 'end' })
    await s.waitMsg((m) => m.t === 'done', 'done')
    assert.deepEqual(fake.audioFrames.map((f) => f.bytes), [3200, 3200, 0])
  } finally {
    s.ws.close()
  }
})

test('an HA that does not take no_vad is asked once more without it, and push-to-talk still works', async () => {
  fake.voiceScript = { heard: 'turn off the lights', speech: 'Done.', local: true, error: null, stepMs: 0 }
  fake.refuseNoVad = true
  fake.vadBytes = 10 ** 9 // HA's VAD never ends this one: the release does
  const ownClient = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  const logged = []
  const vt = createVoiceTest({ client: ownClient, service: null, log: (l) => logged.push(l) })
  try {
    for (let round = 0; round < 2; round++) {
      const before = fake.commands.filter((c) => c.type === 'assist_pipeline/run').length
      const got = []
      const run = await vt.start({ pipeline: 'pl_totem', mode: 'ptt' }, (m) => got.push(m))
      run.audio(pcm(100))
      run.endAudio()
      const done = await waitFor(() => got.find((m) => m.t === 'done' || m.t === 'error'), { what: 'run end' })
      assert.equal(done.t, 'done', JSON.stringify(done))
      assert.equal(done.summary.heard, 'turn off the lights')
      const runs = fake.commands.filter((c) => c.type === 'assist_pipeline/run').slice(before)
      // First round: refused, then again without it; after that, never sent.
      assert.deepEqual(runs.map((c) => 'no_vad' in c.input), round === 0 ? [true, false] : [false])
    }
    assert.equal(logged.length, 1)
  } finally {
    fake.refuseNoVad = false
    fake.vadBytes = 32000
    ownClient.close()
  }
})

test('tap to talk: HA\'s own end of speech ends the turn; the Totem lane is named when it answers', async () => {
  fake.voiceScript = { heard: 'what is on my calendar today', speech: 'You have standup at ten.', local: false, error: null, stepMs: 0 }
  fake.audioFrames.length = 0
  const s = await openSocket()
  try {
    s.json({ t: 'start', pipeline: 'pl_totem', mode: 'vad' })
    await s.waitMsg((m) => m.t === 'started', 'started')
    for (let i = 0; i < 12 && !s.got.some((m) => m.event?.type === 'stt-vad-end'); i++) {
      s.ws.send(pcm(100))
      await new Promise((r) => setTimeout(r, 15))
    }
    const done = await s.waitMsg((m) => m.t === 'done', 'done')
    const run = fake.commands.filter((c) => c.type === 'assist_pipeline/run').at(-1)
    assert.deepEqual(run.input, { sample_rate: 16000 }, 'VAD on: no no_vad')
    assert.ok(s.got.some((m) => m.event?.type === 'stt-vad-start'))
    assert.equal(done.summary.agent.kind, 'totem')
    assert.equal(done.summary.agent.label, 'Totem voice lane')
    assert.equal(done.summary.speech, 'You have standup at ten.')
  } finally {
    s.ws.close()
  }
})

test('the info read: pipelines with Totem first, wake word only where HA has an engine, the speaker only with a satellite set', async () => {
  const info: any = await (await get('/api/home/voice-test')).json()
  assert.equal(info.sampleRate, 16000)
  assert.equal(info.defaultPipeline, 'pl_totem')
  assert.deepEqual(info.pipelines.map((p) => [p.name, p.wakeWord]), [['Totem', false], ['Local only', false]])
  assert.deepEqual(info.speaker, { entityId: 'media_player.voice_pe', name: 'Voice PE speaker' })
  satellite.value = ''
  try {
    assert.equal((await (await get('/api/home/voice-test')).json() as any).speaker, null)
  } finally {
    satellite.value = 'assist_satellite.voice_pe'
  }

  const s = await openSocket()
  try {
    s.json({ t: 'start', pipeline: 'pl_local', mode: 'wake' })
    const refused = await s.waitMsg((m) => m.t === 'error', 'refusal')
    assert.match(refused.message, /no wake word engine/)
  } finally {
    s.ws.close()
  }

  // With openWakeWord in HA and on the pipeline, "Hey Totem" starts at the wake word.
  fake.addEntity({ entity_id: 'wake_word.openwakeword', state: 'unknown', attributes: { friendly_name: 'openWakeWord' } })
  const local = fake.pipelines.find((p) => p.id === 'pl_local')
  local.wake_word_entity = 'wake_word.openwakeword'
  local.wake_word_id = 'hey_totem'
  fake.voiceScript = { heard: 'turn off the lights', speech: 'Done.', local: true, error: null, stepMs: 0 }
  try {
    const again: any = await (await get('/api/home/voice-test')).json()
    assert.equal(again.pipelines.find((p) => p.id === 'pl_local').wakeWord, true)
    const w = await openSocket()
    try {
      w.json({ t: 'start', pipeline: 'pl_local', mode: 'wake' })
      await w.waitMsg((m) => m.t === 'started', 'started')
      for (let i = 0; i < 20 && !w.got.some((m) => m.t === 'done'); i++) {
        w.ws.send(pcm(100))
        await new Promise((r) => setTimeout(r, 10))
      }
      const done = await w.waitMsg((m) => m.t === 'done', 'done')
      assert.equal(fake.commands.filter((c) => c.type === 'assist_pipeline/run').at(-1).start_stage, 'wake_word')
      assert.equal(done.summary.wakePhrase, 'Hey Totem')
      assert.deepEqual(done.summary.stages.map((st) => st.key), ['wake', 'listen', 'stt', 'intent', 'tts'])
    } finally {
      w.ws.close()
    }
  } finally {
    local.wake_word_entity = null
    local.wake_word_id = null
  }
})

test('the HA token is in nothing the browser gets, even when HA puts it in an error', async () => {
  fake.voiceScript = { heard: 'x', speech: 'y', local: true, error: { code: 'intent-failed', message: `Bearer ${fake.token} was not accepted` }, stepMs: 0 }
  const s = await openSocket()
  try {
    s.json({ t: 'start', pipeline: 'pl_totem', mode: 'ptt' })
    await s.waitMsg((m) => m.t === 'started', 'started')
    s.ws.send(pcm(100))
    s.json({ t: 'end' })
    const done = await s.waitMsg((m) => m.t === 'done', 'done')
    assert.equal(done.summary.error.code, 'intent-failed')
    assert.match(done.summary.error.message, /\[redacted\]/)
    // An unknown pipeline's refusal comes back as words too.
    s.json({ t: 'start', pipeline: 'pl_nope', mode: 'ptt' })
    await s.waitMsg((m) => m.t === 'error', 'refusal')
  } finally {
    s.ws.close()
  }
  const info = await (await get('/api/home/voice-test')).text()
  const noise = Buffer.from(await (await get('/api/home/voice-test/noise')).arrayBuffer()).toString('latin1')
  for (const seen of [s.raw.join('\n'), info, noise]) assert.ok(!seen.includes(fake.token), 'no HA token')
})

test('the brown noise comes from HA\'s media through Totem; an address off HA\'s media is refused', async () => {
  const r = await get('/api/home/voice-test/noise')
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'audio/flac')
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), fake.noiseAudio)
  assert.ok(fake.commands.some((c) => c.type === 'media_source/resolve_media' && c.media_content_id === 'media-source://media_source/local/brown-noise/brown-noise-loop.flac'))
})

test('the client fetches media only by a plain path on HA', async () => {
  for (const path of ['https://elsewhere.example/a.mp3', '//elsewhere.example/a.mp3', '/api/tts_proxy/..', '/api/tts_proxy/../states', '/media/./x', 'api/states']) {
    await assert.rejects(client.fetchMedia(path), /bad media path/, path)
  }
})

test('an address off HA\'s media is never fetched', async () => {
  const other = createVoiceTest({ client, service: null })
  fake.onCommand('media_source/resolve_media', () => ({ url: 'https://elsewhere.example/brown.flac', mime_type: 'audio/flac' }))
  try {
    await assert.rejects(other.noise(), /unexpected address/)
  } finally {
    fake.offCommand('media_source/resolve_media')
  }
})

test('playing on the nightstand speaker goes through the home service with the answer\'s media id', async () => {
  fake.voiceScript = { heard: 'hi', speech: 'Hello.', local: true, error: null, stepMs: 0 }
  const s = await openSocket()
  let audioId
  try {
    s.json({ t: 'start', pipeline: 'pl_totem', mode: 'ptt' })
    await s.waitMsg((m) => m.t === 'started', 'started')
    s.ws.send(pcm(50))
    s.json({ t: 'end' })
    audioId = (await s.waitMsg((m) => m.event?.type === 'tts-end', 'tts-end')).event.data.audioId
  } finally {
    s.ws.close()
  }
  const post = (body) => fetch(`${base}/api/home/voice-test/speaker`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const r = await post({ audioId })
  assert.equal(r.status, 200)
  const { call, ctx } = calls.at(-1)
  assert.deepEqual(call.target, { entity_id: 'media_player.voice_pe' })
  assert.equal(call.domain, 'media_player')
  assert.equal(call.service, 'play_media')
  assert.match(call.data.media_content_id, /^media-source:\/\/tts\//)
  assert.equal(ctx.actor, 'owner')
  assert.equal((await post({ audioId: '00000000-0000-0000-0000-000000000000' })).status, 404)
  assert.equal((await post({ audioId: 'not an id' })).status, 400)
  satellite.value = ''
  try {
    assert.equal((await post({ audioId })).status, 409)
  } finally {
    satellite.value = 'assist_satellite.voice_pe'
  }
})

test('the socket opens for a session or the bearer, and a run starts only for a session or the approval code', async () => {
  await assert.rejects(openSocket([VOICE_TEST_SUBPROTOCOL], {}), /HTTP 401/)
  await assert.rejects(openSocket([VOICE_TEST_SUBPROTOCOL, `totem.bearer.${Buffer.from('wrong').toString('base64url')}`], {}), /HTTP 401/)
  fake.voiceScript = { heard: 'unlock the front door', speech: 'Done.', local: true, error: null, stepMs: 0 }
  const runsBefore = fake.commands.filter((c) => c.type === 'assist_pipeline/run').length

  // The bearer alone (every agent holds it) opens the socket, is told up front, and never reaches Assist.
  const agent = await openSocket([VOICE_TEST_SUBPROTOCOL, bearerProtocol], {})
  try {
    const ready = await agent.waitMsg((m) => m.t === 'ready', 'ready')
    assert.equal(ready.run, false)
    assert.equal(ready.code, 'APPROVAL_NEEDS_OWNER')
    agent.json({ t: 'start', id: 'turn-a', pipeline: 'pl_totem', mode: 'ptt' })
    agent.ws.send(pcm(100))
    agent.json({ t: 'end' })
    const refused = await agent.waitMsg((m) => m.t === 'error', 'refusal')
    assert.equal(refused.id, 'turn-a')
    assert.equal(refused.code, 'APPROVAL_NEEDS_OWNER')
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(fake.commands.filter((c) => c.type === 'assist_pipeline/run').length, runsBefore, 'nothing reached Home Assistant')
  } finally {
    agent.ws.close()
  }

  // The bearer with the approval code (a bearer-only dashboard on the owner's device) may run.
  const withCode = await openSocket([VOICE_TEST_SUBPROTOCOL, bearerProtocol, `totem.approval.${Buffer.from(APPROVAL_CODE).toString('base64url')}`], {})
  try {
    assert.equal((await withCode.waitMsg((m) => m.t === 'ready', 'ready')).run, true)
    withCode.json({ t: 'start', id: 'turn-b', pipeline: 'pl_totem', mode: 'ptt' })
    withCode.ws.send(pcm(100))
    withCode.json({ t: 'end' })
    const done = await withCode.waitMsg((m) => m.t === 'done', 'done')
    assert.equal(done.id, 'turn-b')
    assert.ok(withCode.got.filter((m) => m.t === 'event').every((m) => m.id === 'turn-b'), 'every message names its turn')
  } finally {
    withCode.ws.close()
  }
})

test('a refusal from the pipeline is the request\'s problem, not Home Assistant\'s health', async () => {
  const errors = []
  const runs = { track: async (_s, fn) => fn(), record: (r) => errors.push(r) }
  const own = createHomeClient({ url: () => fake.url, token: () => fake.token, runs, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  fake.onCommand('assist_pipeline/run', () => { throw fakeError('wake-engine-missing', 'No wake word engine') })
  try {
    const st = await own.stream('assist_pipeline/run', { start_stage: 'wake_word', end_stage: 'tts', input: { sample_rate: 16000 } })
    const err = await st.result.then(() => null, (e) => e)
    assert.equal(err.status, 400)
    assert.equal(err.code, 'wake-engine-missing')
    assert.deepEqual(errors.filter((r) => r.ok === false), [], 'no source failure recorded')
  } finally {
    fake.offCommand('assist_pipeline/run')
    own.close()
  }
})

test('a token HA refused is not sent again for media either', async () => {
  const own = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  fake.rejectAuth = true
  try {
    await assert.rejects(own.states(), /refused the token/)
    const before = fake.requests.length
    await assert.rejects(own.fetchMedia('/api/tts_proxy/anything.mp3'), /Not sent again/)
    assert.equal(fake.requests.length, before, 'no request reached Home Assistant')
  } finally {
    fake.rejectAuth = false
    own.close()
  }
})

test('HA going away mid-run ends it with words, and a cancelled run stops at HA', async () => {
  fake.voiceScript = { heard: 'x', speech: 'y', local: true, error: null, stepMs: 0 }
  const s = await openSocket()
  try {
    s.json({ t: 'start', pipeline: 'pl_totem', mode: 'ptt' })
    await s.waitMsg((m) => m.t === 'started', 'started')
    s.json({ t: 'cancel' })
    await waitFor(() => fake.commands.some((c) => c.type === 'unsubscribe_events'), { what: 'the run unsubscribed at HA' })

    s.json({ t: 'start', pipeline: 'pl_totem', mode: 'ptt' })
    await waitFor(() => s.got.filter((m) => m.t === 'started').length === 2, { what: 'second start' })
    fake.dropConnections()
    const err = await s.waitMsg((m) => m.t === 'error' && m.code === 'closed', 'closed')
    assert.ok(err.message)
  } finally {
    s.ws.close()
  }
})
