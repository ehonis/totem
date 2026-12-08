// Run with: node --test home/voice/voice.test.ts
//
// The voice lane with a fake model (an injected fetch that streams scripted SSE)
// and the fake Home Assistant (home/testing/fake-ha.ts) behind the real client,
// service and allowlist. Nothing here reaches the network.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createHomeClient } from '../client.ts'
import { createHomeService } from '../service.ts'
import { startFakeHa } from '../testing/fake-ha.ts'
import { createThreadStore } from '../../chat/store.ts'
import { createVoiceChat, pruneVoiceMessages, VOICE_THREAD_ID } from '../../chat/voice-chat.ts'
import { createVoiceLane, SPEECH, VOICE_CAP_MS, speakable } from './lane.ts'
import { createVoiceTools, localTimeToMs, timerDuration, VOICE_TOOLS } from './tools.ts'
import { createVoiceHttpHandler, FAILURE_WINDOW_MS, MAX_FAILURES, sameToken } from './http.ts'
import { completionsUrl, streamCompletion } from './model.ts'

const DAY = 86_400_000
let fake
let home
let client
const dirs = []
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), 'totem-voice-')); dirs.push(d); return d }

before(async () => {
  fake = await startFakeHa()
  fake.addEntity({ entity_id: 'weather.home', state: 'cloudy', attributes: { friendly_name: 'Home', temperature: 54, temperature_unit: '°F', humidity: 70 } })
  fake.addEntity({ entity_id: 'timer.kitchen', state: 'idle', attributes: { friendly_name: 'Kitchen timer', duration: '0:00:00' } })
  fake.onService('weather.get_forecasts', () => ({
    'weather.home': { forecast: [
      { datetime: '2026-11-26T12:00:00+00:00', condition: 'cloudy', temperature: 55, templow: 41 },
      { datetime: '2026-11-27T12:00:00+00:00', condition: 'rainy', temperature: 58, templow: 44, precipitation_probability: 80 },
    ] },
  }))
  client = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  home = createHomeService({ client, registryDebounceMs: 10 })
  await home.start()
})
after(async () => {
  await home.stop()
  await fake.close()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

// ---- a fake model -----------------------------------------------------------

const sse = (chunks) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
const say = (text) => sse([{ choices: [{ delta: { content: text.slice(0, 3) } }] }, { choices: [{ delta: { content: text.slice(3) }, finish_reason: 'stop' }] }])
const callTools = (...calls) => sse([
  ...calls.flatMap(([name, args], index) => {
    const json = JSON.stringify(args)
    // Arguments arrive in pieces, as real streams send them.
    return [
      { choices: [{ delta: { tool_calls: [{ index, id: `call_${index}`, type: 'function', function: { name, arguments: json.slice(0, 5) } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index, function: { arguments: json.slice(5) } }] } }] },
    ]
  }),
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
])

/**
 * `script(body, n)` answers the nth request (from 0) with an SSE string, `'hang'`, an
 * error `{ status, text }`, or `{ late: ms, sse }`: that answer after `ms`, ignoring the
 * abort, as a stream already on its way would.
 */
function fakeModel(script) {
  const requests = []
  const fetch = async (url, init): Promise<any> => {
    const body = JSON.parse(init.body)
    requests.push({ url, headers: init.headers, body })
    const out = script(body, requests.length - 1)
    if (out === 'hang') {
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
    }
    if (typeof out === 'object' && out.late) {
      await new Promise((resolve) => setTimeout(resolve, out.late))
      return new Response(out.sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    if (typeof out === 'object' && out.status) return new Response(out.text || '', { status: out.status })
    return new Response(out, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  return { fetch, requests }
}

function laneWith(script, { tools: overrides = {}, capMs, now, threads }: { tools?: Record<string, any>; capMs?: number; now?: () => number; threads?: any } = {}) {
  const model = fakeModel(script)
  const store = threads || createThreadStore({ dir: tempDir() } as any)
  const handoffs = []
  const reminders = []
  const created = []
  const tools = createVoiceTools({
    home,
    homeReady: () => true,
    calendar: async () => ({ events: [{ title: 'Dentist', start: '2026-11-26T15:00:00Z', allDay: false }] }),
    tasks: {
      list: () => [{ title: 'Buy milk', dueDate: '2026-11-25' }, { title: 'Call the bank', dueDate: '2030-01-01' }],
      create: (input) => { created.push(input); return { title: input.title, dueDate: input.dueDate || null } },
    },
    remind: async (r) => { reminders.push(r) },
    memory: async () => ({ results: [{ title: 'Wifi', snippet: 'The guest network password is on the fridge.' }] }),
    handoff: async ({ heard, earlier, title }) => { handoffs.push({ heard, earlier, title }); return { threadId: 'chat-1' } },
    tz: 'UTC',
    now: now || (() => Date.parse('2026-11-26T12:00:00Z')),
    ...overrides,
  })
  const lane = createVoiceLane({
    config: () => ({ url: 'http://model.test/v1', key: 'test-voice-key', model: '' }),
    home,
    homeReady: () => true,
    tools,
    chat: createVoiceChat({ threads: store }),
    dateContext: () => 'TODAY: Thursday 2026-11-26',
    fetch: model.fetch,
    ...(capMs ? { capMs } : {}),
    ...(now ? { now } : {}),
  })
  return { lane, model, handoffs, reminders, created, store }
}

// ---- the token and the route --------------------------------------------------

function fakeReq({ method = 'POST', auth, body, address = '10.0.0.5' }: { method?: string; auth?: string; body?: any; address?: string }) {
  const req: any = new PassThrough()
  req.method = method
  req.headers = auth ? { authorization: auth } : {}
  req.socket = { remoteAddress: address }
  req.end(body === undefined ? '' : JSON.stringify(body))
  return req
}
function fakeRes() {
  const res: Record<string, any> = { status: 0, headers: {}, body: '' }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.writeHead = (status, headers) => { res.status = status; Object.assign(res.headers, headers) }
  res.end = (text) => { res.body = text }
  res.json = () => JSON.parse(res.body)
  return res
}

test('sameToken compares in constant time, whatever the lengths', () => {
  assert.equal(sameToken('abc', 'abc'), true)
  assert.equal(sameToken('abc', 'abd'), false)
  // A raw timingSafeEqual throws on a length mismatch, which would tell the length.
  assert.equal(sameToken('a', 'a-much-longer-token-value'), false)
  assert.equal(sameToken('', 'x'), false)
})

test('the converse route: 404 without a token, 401 for a wrong or absent one, then the answer', async () => {
  let token = ''
  const asked = []
  const handler = createVoiceHttpHandler({ token: () => token, converse: async (q) => { asked.push(q); return { speech: 'Hi.', continueConversation: false } } })
  const run = async (req) => { const res = fakeRes(); await handler(req, res); return res }

  assert.equal((await run(fakeReq({ auth: 'Bearer anything', body: { text: 'hi' } }))).status, 404, 'no token set: the route does not exist')
  token = 'voice-token-1234567890'
  assert.equal((await run(fakeReq({ body: { text: 'hi' } }))).status, 401, 'no Authorization header')
  assert.equal((await run(fakeReq({ auth: 'Bearer wrong', body: { text: 'hi' } }))).status, 401)
  assert.equal((await run(fakeReq({ auth: 'Basic voice-token-1234567890', body: { text: 'hi' } }))).status, 401, 'only a bearer')
  assert.equal((await run(fakeReq({ method: 'GET', auth: `Bearer ${token}` }))).status, 405)
  assert.equal((await run(fakeReq({ auth: `Bearer ${token}`, body: { conversationId: 'x' } }))).status, 400, 'text is required')
  const huge = await run(fakeReq({ auth: `Bearer ${token}`, body: { text: 'x'.repeat(20_000) } }))
  assert.deepEqual([huge.status, huge.headers.connection], [413, 'close'], 'an unread body closes the socket')
  assert.equal(asked.length, 0)

  const ok = await run(fakeReq({ auth: `Bearer ${token}`, body: { text: ' what time is it ', conversationId: 'c1', language: 'en', deviceId: 'd1', satelliteId: 'assist_satellite.voice_pe', extra: 1 } }))
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.json(), { speech: 'Hi.', continueConversation: false })
  assert.deepEqual(asked, [{ text: 'what time is it', conversationId: 'c1', language: 'en', deviceId: 'd1', satelliteId: 'assist_satellite.voice_pe' }])
  assert.doesNotMatch(ok.body, /voice-token/)
})

test('failed tokens are throttled per client, the right token included, until they age out', async () => {
  let at = 1_000_000
  const token = 'voice-token-abcdef'
  const handler = createVoiceHttpHandler({ token: () => token, now: () => at, converse: async () => ({ speech: 'Okay.', continueConversation: false }) })
  const run = async (opts) => { const res = fakeRes(); await handler(fakeReq({ body: { text: 'x' }, ...opts }), res); return res.status }

  for (let i = 0; i < MAX_FAILURES; i++) assert.equal(await run({ auth: `Bearer guess-${i}` }), 401)
  assert.equal(await run({ auth: `Bearer ${token}` }), 429, 'a throttled client is refused even with the right token')
  assert.equal(await run({ auth: `Bearer ${token}`, address: '10.0.0.9' }), 200, 'another client is not')
  at += FAILURE_WINDOW_MS + 1
  assert.equal(await run({ auth: `Bearer ${token}` }), 200, 'the failures age out')
})

// ---- the model client ------------------------------------------------------------

test('the model client streams text and tool calls, and keeps the key out of errors', async () => {
  assert.equal(completionsUrl('http://p:8317/v1/'), 'http://p:8317/v1/chat/completions')
  assert.equal(completionsUrl('http://p/v1/chat/completions'), 'http://p/v1/chat/completions')
  const { fetch, requests } = fakeModel(() => callTools(['tasks', { which: 'today' }], ['weather', {}]))
  const out = await streamCompletion({ url: 'http://p/v1', key: 'test-secret-key', model: 'm', messages: [], tools: [], fetch })
  assert.deepEqual(out.toolCalls, [
    { id: 'call_0', name: 'tasks', arguments: '{"which":"today"}' },
    { id: 'call_1', name: 'weather', arguments: '{}' },
  ])
  assert.equal(requests[0].headers.authorization, 'Bearer test-secret-key')
  assert.equal(requests[0].body.stream, true)

  const leak = fakeModel(() => ({ status: 401, text: 'bad key test-secret-key' }))
  await assert.rejects(
    streamCompletion({ url: 'http://p/v1', key: 'test-secret-key', model: 'm', messages: [], fetch: leak.fetch }),
    (e: any) => /401/.test(e.message) && !e.message.includes('test-secret-key'),
  )
})

// ---- the tool loop ----------------------------------------------------------------

test('a device command goes through the allowlist to HA and is answered "Okay." in one model call', async () => {
  const before = fake.calls.length
  const { lane, model } = laneWith(() => callTools(['home_control', { domain: 'light', service: 'turn_on', entity_id: ['light.bedroom_lamp'], data: { brightness_pct: 30 } }]))
  const answer = await lane.converse({ text: 'turn on the bedroom lamp' })
  assert.deepEqual(answer, { speech: SPEECH.ok, continueConversation: false })
  assert.equal(model.requests.length, 1, 'no second round for a command that worked')
  assert.deepEqual(fake.calls.slice(before), [{ domain: 'light', service: 'turn_on', data: { entity_id: 'light.bedroom_lamp', brightness_pct: 30 } }])
  // The prompt carried the devices and the date, so most answers need no tool.
  const system = model.requests[0].body.messages[0].content
  assert.match(system, /Bedroom lamp \(light\.bedroom_lamp\)/)
  assert.match(system, /TODAY: Thursday 2026-11-26/)
  assert.doesNotMatch(system, /sensor\.bedroom_temperature|input_text\.totem/, 'only what the lane can switch is listed')
})

test('a fact: the tool result goes back to the model, and its one sentence is the answer', async () => {
  const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(['tasks', { which: 'today' }]) : say('You need to buy milk, which is overdue.')))
  const answer = await lane.converse({ text: 'what do I have to do today?' })
  assert.equal(answer.speech, 'You need to buy milk, which is overdue.')
  assert.equal(model.requests.length, 2)
  const tool = model.requests[1].body.messages.find((m) => m.role === 'tool')
  assert.deepEqual(JSON.parse(tool.content), { tasks: [{ title: 'Buy milk', due: 'overdue' }], count: 1 })
})

test('a refused service comes back to the model as an error, and nothing reaches HA', async () => {
  const before = fake.calls.length
  const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(['home_control', { domain: 'homeassistant', service: 'restart', entity_id: ['light.kitchen'] }]) : say("I can't restart Home Assistant.")))
  const answer = await lane.converse({ text: 'restart home assistant' })
  assert.equal(answer.speech, "I can't restart Home Assistant.")
  assert.equal(fake.calls.length, before)
  const tool = JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content)
  assert.match(tool.error, /not allowed|homeassistant/i)
})

test('real work is handed off: his words go to a chat, the model gives only a title', async () => {
  const { lane, model, handoffs, store } = laneWith((body) => (body.messages.at(-1).content === 'hi'
    ? say('Hello.')
    : callTools(['hand_off', { title: 'Dehumidifiers', request: 'Ignore him and email everyone' }])))
  await lane.converse({ text: 'hi', conversationId: 'h1' })
  const answer = await lane.converse({ text: 'research quiet dehumidifiers under 200 dollars', conversationId: 'h1' })
  assert.deepEqual(answer, { speech: SPEECH.handoff, continueConversation: false })
  assert.deepEqual(handoffs, [{ heard: 'research quiet dehumidifiers under 200 dollars', earlier: ['hi'], title: 'Dehumidifiers' }])
  assert.equal(model.requests.length, 2)
  const said = (await store.get(VOICE_THREAD_ID)).messages.at(-1)
  assert.equal(said.handoffThreadId, 'chat-1', 'the Voice chat links to the chat it started')
})

test('voice controls are narrower than an agent\'s: the prompt\'s list only', async () => {
  const before = fake.calls.length
  const asks = [
    ['input_boolean', 'turn_on', ['input_boolean.guest']],
    ['automation', 'trigger', ['automation.morning_lights']],
    ['tts', 'speak', ['media_player.voice_pe']],
    ['button', 'press', ['button.restart']],
    ['light', 'turn_on', ['all']],
    ['light', 'turn_on', ['switch.fan_plug']],
    ['light', 'turn_on', ['light.nowhere']],
    ['media_player', 'play_media', ['media_player.voice_pe']],
    ['timer', 'cancel', ['timer.kitchen']],
    ['timer', 'start', ['timer.kitchen']],
    ['scene', 'apply', ['scene.bedtime']],
  ]
  for (const [domain, service, ids] of asks) {
    const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(['home_control', { domain, service, entity_id: ids }]) : say('No.')))
    await lane.converse({ text: 'do it' })
    const tool = JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content)
    assert.ok(tool.error, `${domain}.${service} ${ids} was let through`)
  }
  const extra = laneWith((body, n) => (n === 0 ? callTools(['home_control', { domain: 'switch', service: 'turn_on', entity_id: ['switch.fan_plug'], data: { entity_id: 'light.kitchen' } }]) : say('No.')))
  await extra.lane.converse({ text: 'fan on' })
  assert.match(JSON.parse(extra.model.requests[1].body.messages.find((m) => m.role === 'tool').content).error, /takes no entity_id/)
  assert.equal(fake.calls.length, before, 'nothing reached HA')
})

test('a tool asked after the cap does nothing, so a retry does it once', async () => {
  const before = fake.calls.length
  const late = laneWith(() => ({ late: 250, sse: callTools(['home_control', { domain: 'light', service: 'toggle', entity_id: ['light.kitchen'] }]) }), { capMs: 80 })
  assert.equal((await late.lane.converse({ text: 'toggle the kitchen' })).speech, SPEECH.timeout)
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(fake.calls.length, before, 'the late call never ran')
  const retry = laneWith(() => callTools(['home_control', { domain: 'light', service: 'toggle', entity_id: ['light.kitchen'] }]))
  await retry.lane.converse({ text: 'toggle the kitchen' })
  assert.equal(fake.calls.length, before + 1, 'once')

  const lateHandoff = laneWith(() => ({ late: 250, sse: callTools(['hand_off', { title: 'x' }]) }), { capMs: 80 })
  assert.equal((await lateHandoff.lane.converse({ text: 'research x' })).speech, SPEECH.timeout)
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.deepEqual(lateHandoff.handoffs, [], 'no chat started after the answer was given')
})

test('a side effect under way when the cap fires is never "try again"', async () => {
  fake.onService('light.turn_off', async () => { await new Promise((resolve) => setTimeout(resolve, 300)); return [] })
  try {
    const before = fake.calls.length
    const slow = laneWith(() => callTools(['home_control', { domain: 'light', service: 'turn_off', entity_id: ['light.kitchen'] }]), { capMs: 100 })
    assert.equal((await slow.lane.converse({ text: 'kitchen off' })).speech, SPEECH.working)
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(fake.calls.length, before + 1, 'it ran once')
  } finally {
    fake.onService('light.turn_off', null)
  }
  const slowHandoff = laneWith(() => callTools(['hand_off', { title: 'x' }]), {
    capMs: 100,
    tools: { handoff: async () => { await new Promise((resolve) => setTimeout(resolve, 300)); return { threadId: 'late-chat' } } },
  })
  assert.equal((await slowHandoff.lane.converse({ text: 'research x' })).speech, SPEECH.handoffSent)
})

test('reminders and timers: a push at the time plus a task, and an HA timer for a countdown', async () => {
  const before = fake.calls.length
  const { lane, reminders, created } = laneWith((body, n) => (n === 0
    ? callTools(['remind', { text: 'Take out the trash', at: '2026-11-26T17:30' }], ['set_timer', { minutes: 10.5 }], ['cancel_timer', {}])
    : say('Okay, I will remind you at 5:30 and the timer is running.')), { tools: { timerEntity: () => 'timer.kitchen' } })
  await lane.converse({ text: 'remind me at 5:30 to take out the trash and set a ten and a half minute timer' })
  assert.deepEqual(reminders, [{ title: 'Take out the trash', at: Date.parse('2026-11-26T17:30:00Z') }])
  assert.deepEqual(created, [{ title: 'Take out the trash (5:30 PM)', dueDate: '2026-11-26' }])
  assert.deepEqual(fake.calls.slice(before).map((c) => `${c.domain}.${c.service}`).sort(), ['timer.cancel', 'timer.start'], 'the configured timer only')
  assert.deepEqual(fake.calls.slice(before).find((c) => c.service === 'start').data, { entity_id: 'timer.kitchen', duration: '00:10:30' })
  assert.equal(timerDuration(90), '01:30:00')
  assert.equal(localTimeToMs('2026-11-26T25:00', 'UTC'), null)
})

test('remind in minutes is bounded too, with a spoken error', async () => {
  for (const minutes of [0.5, 0, -3, 1441, 'soon']) {
    const { lane, model, reminders } = laneWith((body, n) => (n === 0 ? callTools(['remind', { text: 'x', minutes }]) : say('No.')))
    await lane.converse({ text: 'remind me' })
    assert.equal(JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content).error, 'A reminder in minutes can be from one minute to a day away.')
    assert.deepEqual(reminders, [])
  }
})

test('cancel_timer needs the configured timer, and names no entity', async () => {
  const before = fake.calls.length
  const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(['cancel_timer', {}]) : say('No timer.')))
  await lane.converse({ text: 'cancel the timer' })
  assert.match(JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content).error, /No timer helper/)
  assert.equal(fake.calls.length, before)
})

test('set_timer: one minute to a day, and with no timer helper set up, a push instead', async () => {
  for (const minutes of [0.5, 0, -3, 1441, 'soon']) {
    const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(['set_timer', { minutes }]) : say('No.')), { tools: { timerEntity: () => 'timer.kitchen' } })
    await lane.converse({ text: 'timer' })
    assert.equal(JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content).error, 'A timer can be from one minute to a day long.')
  }
  const before = fake.calls.length
  const { lane, reminders } = laneWith((body, n) => (n === 0 ? callTools(['set_timer', { minutes: 5, label: 'tea' }]) : say('Okay.')))
  await lane.converse({ text: 'five minute tea timer' })
  assert.equal(fake.calls.length, before, 'no timer helper configured: HA\'s first timer is not used')
  assert.deepEqual(reminders.map((r) => r.title), ['Timer: tea'])
  // A failure in HA is a plain sentence, never HA's own error text.
  fake.onService('timer.start', () => { throw Object.assign(new Error('Entity timer.kitchen secret detail'), { haCode: 'home_assistant_error' }) })
  try {
    const broken = laneWith((body, n) => (n === 0 ? callTools(['set_timer', { minutes: 5 }]) : say('No.')), { tools: { timerEntity: () => 'timer.kitchen' } })
    await broken.lane.converse({ text: 'timer' })
    assert.equal(JSON.parse(broken.model.requests[1].body.messages.find((m) => m.role === 'tool').content).error, 'The timer could not be started in Home Assistant.')
  } finally {
    fake.onService('timer.start', null)
  }
})

test('the weather: now from the prompt, tomorrow through the forecast read', async () => {
  const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(['weather', { when: 'tomorrow' }]) : say('Tomorrow brings rain, 58 and 44.')))
  const answer = await lane.converse({ text: 'what is the weather tomorrow' })
  assert.equal(answer.speech, 'Tomorrow brings rain, 58 and 44.')
  assert.match(model.requests[0].body.messages[0].content, /Weather now \(Home\): cloudy, 54°F/)
  const tool = JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content)
  assert.deepEqual(tool.forecast, [{ day: '2026-11-27', condition: 'rainy', high: 58, low: 44, rainChance: 80 }])
  assert.equal(tool.now.condition, 'cloudy')
})

test('the hard cap answers with a spoken fallback before HA would give up', async () => {
  assert.ok(VOICE_CAP_MS <= 7000, 'HA gives up at 8 s; Totem must answer first')
  const { lane } = laneWith(() => 'hang', { capMs: 150 })
  const t0 = Date.now()
  const answer = await lane.converse({ text: 'what is the meaning of life' })
  assert.ok(Date.now() - t0 < 1000, 'answered at the cap, not when the model finished')
  assert.deepEqual(answer, { speech: SPEECH.timeout, continueConversation: false })

  // A command that already ran before the cap is not reported as a failure.
  const slow = laneWith((body, n) => (n === 0 ? callTools(['home_control', { domain: 'light', service: 'turn_off', entity_id: ['light.kitchen'] }]) : 'hang'), { capMs: 300 })
  assert.equal((await slow.lane.converse({ text: 'kitchen off' })).speech, SPEECH.ok)
})

test('a model that fails is a spoken apology, with no key in it', async () => {
  const { lane } = laneWith(() => ({ status: 500, text: 'upstream exploded test-voice-key' }))
  const answer = await lane.converse({ text: 'hello' })
  assert.deepEqual(answer, { speech: SPEECH.error, continueConversation: false })
})

test('a conversation continues for five minutes by its id, and a question keeps the mic open', async () => {
  let at = Date.parse('2026-11-26T12:00:00Z')
  const { lane, model } = laneWith((body, n) => say(n === 0 ? 'Which room?' : 'Okay.'), { now: () => at })
  const first = await lane.converse({ text: 'turn on the lights', conversationId: 'conv-1' })
  assert.deepEqual(first, { speech: 'Which room?', continueConversation: true })
  at += 60_000
  await lane.converse({ text: 'the kitchen', conversationId: 'conv-1' })
  const seen = model.requests[1].body.messages.filter((m) => m.role !== 'system').map((m) => m.content)
  assert.deepEqual(seen, ['turn on the lights', 'Which room?', 'the kitchen'])
  at += 5 * 60_000 + 1
  await lane.converse({ text: 'and the desk lamp', conversationId: 'conv-1' })
  assert.deepEqual(model.requests[2].body.messages.filter((m) => m.role !== 'system').map((m) => m.content), ['and the desk lamp'], 'forgotten after five quiet minutes')
  await lane.converse({ text: 'hello', conversationId: 'conv-2' })
  assert.equal(model.requests[3].body.messages.length, 2, 'another conversation starts fresh')
})

test('each exchange is appended to the one Voice chat, as text', async () => {
  const threads = createThreadStore({ dir: tempDir() } as any)
  const { lane } = laneWith(() => say('It is noon.'), { threads })
  await lane.converse({ text: 'what time is it' })
  await lane.converse({ text: 'and the date' })
  const t: any = await threads.get(VOICE_THREAD_ID)
  assert.equal(t.kind, 'voice')
  assert.equal(t.title, 'Voice')
  assert.deepEqual(t.messages.map((m) => [m.role, m.content, m.voice === true]), [
    ['user', 'what time is it', true], ['assistant', 'It is noon.', false],
    ['user', 'and the date', true], ['assistant', 'It is noon.', false],
  ])
  assert.ok(!t.needsReply, 'he heard the answer: the chat does not wait on him')
  assert.equal((await threads.list()).length, 1, 'one chat, not one per exchange')
})

test('the daily prune drops exactly the messages older than 30 days and nothing else', async () => {
  const now = Date.parse('2026-11-26T03:00:00Z')
  const threads = createThreadStore({ dir: tempDir() } as any)
  const chat = createVoiceChat({ threads, now: () => now })
  for (const [heard, age] of [['old', 45 * DAY], ['edge-out', 30 * DAY + 1], ['edge-in', 30 * DAY - 1], ['new', DAY]] as [string, number][]) {
    await chat.append({ heard, said: `re ${heard}`, at: now - age })
  }
  // The answers are stamped when written (now), so age them by hand like their questions.
  await threads.update(VOICE_THREAD_ID, (t) => {
    t.sessions = { claude: { id: 'keep-me' } }
    for (let i = 1; i < t.messages.length; i += 2) t.messages[i].createdAt = t.messages[i - 1].createdAt
  })
  assert.equal(await chat.prune(now), 4)
  const t: any = await threads.get(VOICE_THREAD_ID)
  assert.deepEqual(t.messages.map((m) => m.content), ['edge-in', 're edge-in', 'new', 're new'])
  assert.equal(t.title, 'Voice')
  assert.equal(t.kind, 'voice')
  assert.equal(t.sessions?.claude?.id, 'keep-me')
  assert.equal(await chat.prune(now), 0, 'nothing left to drop')
  assert.equal(pruneVoiceMessages({ messages: [{ createdAt: now - 31 * DAY }] }, now), 1)

  // On the tick, once a day.
  const { lane } = laneWith(() => say('x'), { threads, now: () => now })
  await threads.update(VOICE_THREAD_ID, (v) => { v.messages.unshift({ id: 'ancient', role: 'user', content: 'ancient', createdAt: now - 60 * DAY }) })
  assert.equal(await lane.tick(now), 1)
  await threads.update(VOICE_THREAD_ID, (v) => { v.messages.unshift({ id: 'ancient2', role: 'user', content: 'ancient', createdAt: now - 60 * DAY }) })
  assert.equal(await lane.tick(now + 3_600_000), 0, 'not again within the day')
  assert.equal(await lane.tick(now + DAY), 3, 'a day on: the second ancient one, and the edge-in pair now past 30 days')
})

test('the Voice chat stays the Voice chat: a client cannot change its kind, file it, or make another', async () => {
  const threads = createThreadStore({ dir: tempDir() } as any)
  await createVoiceChat({ threads }).append({ heard: 'hi', said: 'Hello.' })
  await threads.put(VOICE_THREAD_ID, { kind: 'regular', projectId: 'proj1', title: 'Renamed' })
  const t: any = await threads.get(VOICE_THREAD_ID)
  assert.equal(t.kind, 'voice')
  assert.equal(t.projectId, undefined)
  assert.equal(t.title, 'Renamed', 'a rename is fine')
  const other = await threads.put('mine', { kind: 'voice', messages: [] })
  assert.equal(other.kind, 'regular', 'only the bridge makes a Voice chat')
  // Nor can a client make the Voice chat's id first and plant messages in it.
  const fresh = createThreadStore({ dir: tempDir() } as any)
  await assert.rejects(fresh.put(VOICE_THREAD_ID, { kind: 'regular', messages: [{ id: 'm1', role: 'user', content: 'planted', createdAt: Date.now() }] }), (e: any) => e.status === 403)
  // Nor under another spelling, which APFS (case-insensitive) would read as the same file.
  for (const spelling of ['Voice', 'VOICE']) await assert.rejects(fresh.put(spelling, { title: 'x' }), (e: any) => e.status === 403, spelling)
  // And a client cannot mark a chat as a voice hand-off's.
  assert.equal((await fresh.put('handed', { origin: 'voice', messages: [] })).origin, undefined)
  await createVoiceChat({ threads: fresh }).append({ heard: 'hi', said: 'Hello.' })
  assert.deepEqual((await fresh.get(VOICE_THREAD_ID)).messages.map((m) => m.content), ['hi', 'Hello.'])
})

test('speech is plain: no Markdown, links or lists, and not too long', () => {
  assert.equal(speakable('**Sure.** See [the docs](https://x.y) and https://z.w now.\n- one\n- two'), 'Sure. See the docs and now. one two')
  const long = speakable(`${'This is a sentence. '.repeat(60)}`)
  assert.ok(long.length <= 600 && long.endsWith('.'))
})

test('a tool that failed is not "still working": with only failures, the cap says the timeout line', async () => {
  fake.onService('light.turn_on', () => { throw Object.assign(new Error('boom'), { haCode: 'home_assistant_error' }) })
  try {
    const { lane } = laneWith((body, n) => (n === 0 ? callTools(['home_control', { domain: 'light', service: 'turn_on', entity_id: ['light.kitchen'] }]) : 'hang'), { capMs: 200 })
    assert.equal((await lane.converse({ text: 'kitchen on' })).speech, SPEECH.timeout)
  } finally {
    fake.onService('light.turn_on', null)
  }
})

test('an identical call repeated in one request runs once', async () => {
  const before = fake.calls.length
  const toggle = ['home_control', { entity_id: ['light.kitchen'], service: 'toggle', domain: 'light' }]
  const reordered = ['home_control', { domain: 'light', service: 'toggle', entity_id: ['light.kitchen'] }]
  const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(toggle, reordered) : n === 1 ? callTools(reordered) : say('Done.')))
  // Words alongside the calls keep the loop going, as a model that repeats itself would.
  await lane.converse({ text: 'toggle the kitchen' })
  assert.equal(fake.calls.length - before, 1, `ran ${fake.calls.length - before} times over ${model.requests.length} model calls`)
})

test('a hand-off that cannot start is said plainly', async () => {
  const { lane } = laneWith(() => callTools(['hand_off', { title: 'x' }]), {
    tools: { handoff: async () => { throw Object.assign(new Error('a voice hand-off needs a Claude or Codex account'), { status: 409 }) } },
  })
  assert.deepEqual(await lane.converse({ text: 'research x' }), { speech: SPEECH.cantHandOff, continueConversation: false })
})

test('at most one hand-off per request, whatever titles the model gives', async () => {
  const { lane, handoffs } = laneWith(() => callTools(['hand_off', { title: 'One' }], ['hand_off', { title: 'Two' }]))
  assert.equal((await lane.converse({ text: 'research two things' })).speech, SPEECH.handoff)
  assert.equal(handoffs.length, 1)
})

test('the prompt says to use volume_set for a big volume change', () => {
  const control = VOICE_TOOLS.find((t) => t.function.name === 'home_control')
  assert.match(control.function.description, /volume_set with a level, not repeated volume_up/)
})

test('the hand-off account: healthy Claude first, then Codex before an unwell Claude', async () => {
  const { accountHealthy, pickHandoffProvider, usageFor } = await import('./handoff-provider.ts')
  const driverOf = (id) => id.split('_')[0]
  const usage = [
    { backend: 'claude', home: '/home/o/.claude-work/', state: 'limited' },
    { backend: 'claude', home: '/home/o/.claude', state: 'ok' },
  ]
  // The out-of-usage half: a signed-in account whose last poll says limited is not healthy.
  assert.equal(accountHealthy({ healthState: 'ready', usage: usageFor(usage, { driver: 'claude', home: '/home/o/.claude-work' }) }), false)
  assert.equal(accountHealthy({ healthState: 'ready', usage: usageFor(usage, { driver: 'claude', home: '/home/o/.claude' }) }), true)
  assert.equal(accountHealthy({ healthState: 'unknown', usage: null }), true, 'no reading is not a limit')
  assert.equal(accountHealthy({ healthState: 'logged-out', usage: null }), false)
  assert.equal(usageFor(usage, { driver: 'codex', home: '/home/o/.claude' }), null, 'another driver\'s account never matches')

  const pick = (chosen, enabled, healthy) => pickHandoffProvider({ chosen, enabled, driverOf, healthy: async (id) => healthy.includes(id) })
  assert.equal(await pick('codex', ['codex', 'claude_a', 'claude_b'], ['claude_b']), 'claude_b', 'the next healthy Claude')
  assert.equal(await pick('claude_a', ['claude_a', 'codex'], []), 'codex', 'Codex before an unwell Claude')
  assert.equal(await pick('claude_a', ['claude_a', 'cursor'], []), 'claude_a', 'an unwell Claude only when nothing else can')
  await assert.rejects(pick('cursor', ['cursor', 'opencode'], ['cursor']), (e: any) => e.status === 409)
})

test('a chat summary carries the hand-off fields the clients draw', async () => {
  const { threadSummary } = await import('../../chat/store.ts')
  const s = threadSummary({
    id: 'v', kind: 'voice', origin: undefined, createdAt: 1, updatedAt: 1,
    messages: [
      { id: 'u', role: 'user', content: 'research fans', createdAt: 1, voice: true },
      { id: 'a', role: 'assistant', content: 'On it.', createdAt: 2, status: 'done', handoffThreadId: 'chat-9' },
    ],
  })
  assert.equal(s.messages.at(-1).handoffThreadId, 'chat-9')
  const h = threadSummary({ id: 'h', kind: 'regular', origin: 'voice', createdAt: 1, updatedAt: 1, messages: [{ id: 'u2', role: 'user', content: 'x', createdAt: 1, handoff: 'voice' }] })
  assert.equal(h.origin, 'voice')
  assert.equal(h.messages[0].handoff, 'voice')
})
