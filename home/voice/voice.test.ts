// Run with: node --test home/voice/voice.test.ts
//
// The voice lane with a fake model (an injected fetch that streams scripted SSE)
// and the fake Home Assistant (home/testing/fake-ha.ts) behind the real client,
// service and allowlist. Nothing here reaches the network.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createHomeClient } from '../client.ts'
import { createHomeService } from '../service.ts'
import { fakeError, startFakeHa } from '../testing/fake-ha.ts'
import { createThreadStore } from '../../chat/store.ts'
import { createVoiceChat, pruneVoiceMessages, VOICE_THREAD_ID } from '../../chat/voice-chat.ts'
import { alarmCommand, asksForNewAlarm, asksToCancel, minutesFromNow, speakCanceled, stopsLater } from './alarms.ts'
import { cancelRequest, resolveCancel, ringAsked } from './cancel.ts'
import { asksHim, createVoiceLane, SPEECH, VOICE_CAP_MS, speakable, lastQuestion } from './lane.ts'
import { LOOP_PLAYER, sleepCommand } from './playback.ts'
import { createVoiceTools, localTimeToMs, timerDuration, VOICE_TOOLS } from './tools.ts'
import { createVoiceHttpHandler, FAILURE_WINDOW_MS, MAX_FAILURES, sameToken } from './http.ts'
import { completionsUrl, streamCompletion } from './model.ts'
import { createSpeakBack, DETAILS, firstSentences, LONG_RUN_MS, matchOption, matchOptions, plainSpeech, questionSpeech, spokenAnswer } from './speak-back.ts'
import { voiceRefusal } from './outward.ts'
import { createT3ThreadFinder } from '../../todos/t3-lookup.ts'
import { createDevStatus } from './dev-status.ts'
import { HANDOFF_FALLBACK_MODEL, HANDOFF_MODEL, handoffModel, opusSpent } from './handoff-provider.ts'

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
  // The satellite's own LED ring: a light on the satellite's device, not a room light.
  fake.addEntity({ entity_id: 'light.voice_pe_led_ring', state: 'off', device_id: 'dev_voice_pe', attributes: { friendly_name: 'Voice PE LED ring' } })
  fake.addEntity({ entity_id: 'media_player.tv', state: 'playing', attributes: { friendly_name: 'TV' } })
  fake.addEntity({ entity_id: 'script.totem_brown_noise_on', state: 'off', attributes: { friendly_name: 'Brown noise on' } })
  fake.addEntity({ entity_id: 'script.totem_brown_noise_off', state: 'off', attributes: { friendly_name: 'Brown noise off' } })
  fake.addEntity({ entity_id: 'script.totem_rain_on', state: 'off', attributes: { friendly_name: 'Rain sounds on' } })
  fake.addEntity({ entity_id: 'script.totem_ocean_on', state: 'off', attributes: { friendly_name: 'Ocean sounds on' } })
  fake.addEntity({ entity_id: LOOP_PLAYER, state: 'idle', attributes: { volume_level: 0.3, is_volume_muted: false } })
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
    if (typeof out === 'object' && out.status) return new Response(out.text ?? null, { status: out.status })
    return new Response(out, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  return { fetch, requests }
}

function laneWith(script, { tools: overrides = {}, capMs, now, threads, continueChat, fallback = '' }: { fallback?: string; tools?: Record<string, any>; capMs?: number; now?: () => number; threads?: any; continueChat?: any } = {}) {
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
    // A satellite that can speak the answer back, as the bridge's speak-back says.
    handoff: async ({ heard, earlier, title }) => { handoffs.push({ heard, earlier, title }); return { threadId: 'chat-1', speakBack: true } },
    tz: 'UTC',
    now: now || (() => Date.parse('2026-11-26T12:00:00Z')),
    ...overrides,
  })
  const lane = createVoiceLane({
    config: () => ({ url: 'http://model.test/v1', key: 'test-voice-key', model: '', fallback }),
    home,
    homeReady: () => true,
    tools,
    chat: createVoiceChat({ threads: store }),
    dateContext: () => 'TODAY: Thursday 2026-11-26',
    fetch: model.fetch,
    ...(capMs ? { capMs } : {}),
    ...(now ? { now } : {}),
    ...(continueChat ? { continueChat } : {}),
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

test('the model is asked with thinking off and room to answer, and a server without reasoning_effort is asked again without it', async () => {
  const { fetch, requests } = fakeModel(() => say('Okay.'))
  const out = await streamCompletion({ url: 'http://p/v1', model: 'm', messages: [], fetch })
  assert.equal(out.text, 'Okay.')
  assert.equal(requests[0].body.reasoning_effort, 'none')
  assert.ok(requests[0].body.max_tokens >= 1024)

  const old = fakeModel((body) => (body.reasoning_effort ? { status: 422, text: 'Unrecognized request argument supplied: reasoning_effort' } : say('Hi there.')))
  assert.equal((await streamCompletion({ url: 'http://old/v1', model: 'm', messages: [], fetch: old.fetch })).text, 'Hi there.')
  assert.equal(old.requests.length, 2)
  assert.equal(old.requests[1].body.reasoning_effort, undefined)
  // The refusal is remembered: the next call goes straight to the request without it.
  assert.equal((await streamCompletion({ url: 'http://old/v1', model: 'm', messages: [], fetch: old.fetch })).text, 'Hi there.')
  assert.equal(old.requests.length, 3)
  assert.equal(old.requests[2].body.reasoning_effort, undefined)

  const other = fakeModel(() => ({ status: 400, text: 'bad messages' }))
  await assert.rejects(streamCompletion({ url: 'http://p/v1', model: 'm', messages: [], fetch: other.fetch }), /400: bad messages/)
  assert.equal(other.requests.length, 1)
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

test('a command that worked with a preamble beside it is still "Okay." in one model call', async () => {
  const preamble = sse([
    { choices: [{ delta: { content: "I'll turn off the lamp." } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'home_control', arguments: JSON.stringify({ domain: 'light', service: 'turn_off', entity_id: ['light.bedroom_lamp'] }) } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ])
  const { lane, model } = laneWith(() => preamble)
  const answer = await lane.converse({ text: 'can you turn off the lamp' })
  assert.equal(answer.speech, SPEECH.ok)
  assert.equal(model.requests.length, 1)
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

test('only the alarm engine can confirm a spoken wake-up', async () => {
  const text = 'Wake me up at 6 tomorrow'
  const invented = laneWith(() => say('Alarm set for 6 AM.'))
  assert.match((await invented.lane.converse({ text })).speech, /couldn't set/)
  const ask = laneWith(() => say('What time?'))
  assert.equal((await ask.lane.converse({ text: 'Set an alarm' })).continueConversation, true)
  const followUp = laneWith((body, n) => n === 0 ? say('What time?') : n === 1
    ? callTools(['remind', { text: 'Wake up', minutes: 3 }]) : say('Done.'))
  await followUp.lane.converse({ text: 'Set an alarm', conversationId: 'wake' })
  const reply = await followUp.lane.converse({ text: 'In three minutes', conversationId: 'wake' })
  assert.match(reply.speech, /couldn't set/)
  assert.deepEqual(followUp.reminders, [])
  const alarms = { setVoice: async () => ({ synced: true, timeZone: 'UTC', alarms: [{ date: '2026-11-27', time: '06:00' }] }) }
  const mixed = laneWith(() => callTools(['remind', { minutes: 3 }], ['set_alarm', { alarms: [{ time: '06:00' }] }]), { tools: { alarms } })
  assert.match((await mixed.lane.converse({ text })).speech, /Alarm set for 6:00 AM tomorrow/)
  assert.deepEqual(mixed.reminders, [])
  assert.equal((await mixed.lane.converse({ text: 'Play ocean waves at six to wake me' })).speech, 'Alarm set for 6:00 AM tomorrow.')
  const calendar = laneWith((body, n) => n === 0
    ? callTools(['calendar', { day: 'tomorrow' }], ['set_alarm', { alarms: [{ time: '06:00' }] }])
    : say('You have a dentist appointment.'), { tools: { alarms } })
  const answer = await calendar.lane.converse({ text: 'Wake me up at six and check my calendar' })
  assert.equal(answer.speech, 'Alarm set for 6:00 AM tomorrow. You have a dentist appointment.')
})

test('alarm requests redirect a misrouted timer or reminder and never queue a phone wake-up', async () => {
  for (const [text, wrong, minutes] of [['I need you to set an alarm for one minute.', 'set_timer', 1], ['Could you maybe wake me up in like three minutes', 'remind', 3]] as const) {
    const alarms = {
      setVoice: async (requests) => ({ synced: false, alarms: requests }),
    }
    const { lane, reminders, created, model } = laneWith((body, n) => n === 0
      ? callTools([wrong, { minutes, text: 'Wake up' }])
      : callTools(['set_alarm', { alarms: [{ minutes }] }]), { tools: { alarms } })
    const reply = await lane.converse({ text })
    assert.match(model.requests[1].body.messages.at(-1).content, /set_alarm/)
    assert.match(reply.speech, /could not confirm/)
    assert.deepEqual(reminders, [])
    assert.deepEqual(created, [])
  }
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
  assert.ok(Date.now() - t0 < 5000, 'answered at the cap, not when the model finished')
  assert.deepEqual(answer, { speech: SPEECH.timeout, continueConversation: false })

  // A command that already ran before the cap is not reported as a failure.
  const slow = laneWith((body, n) => (n === 0 ? callTools(['home_control', { domain: 'light', service: 'turn_off', entity_id: ['light.kitchen'] }]) : 'hang'), { capMs: 1500 })
  assert.equal((await slow.lane.converse({ text: 'kitchen off' })).speech, SPEECH.ok)
})

test('a cooldown, upstream error or empty first answer uses the backup for the remaining turn', async () => {
  for (const first of [{ status: 429 }, { status: 503 }, { status: 204 }, { status: 200, text: ' ' }, say('')]) {
    const { lane, model, store } = laneWith((_body, n) => [first, callTools(['tasks', {}]), say('Buy milk.')][n], { fallback: 'backup' })
    assert.equal((await lane.converse({ text: 'my tasks' })).speech, 'Buy milk.')
    assert.deepEqual(model.requests.map((r) => r.body.model), ['claude-haiku-5-5', 'backup', 'backup'])
    assert.equal(model.requests[0].url, model.requests[1].url)
    assert.equal((await store.get(VOICE_THREAD_ID)).messages.at(-1).model, 'backup')
  }
})

test('voice uses ordered backups once each and stays with the first one that answers', async () => {
  const fallback = ' claude-haiku-5-5, sonnet, , sonnet, luna '
  const { lane, model } = laneWith((_body, n) => [
    { status: 429 }, { status: 429 }, callTools(['tasks', {}]), say('Buy milk.'),
  ][n], { fallback })
  assert.equal((await lane.converse({ text: 'my tasks' })).speech, 'Buy milk.')
  assert.deepEqual(model.requests.map((r) => r.body.model), ['claude-haiku-5-5', 'sonnet', 'luna', 'luna'])
})

test('the backup has a full tool loop to confirm a task it wrote', async () => {
  const script = [
    { status: 429 },
    callTools(['calendar', {}]),
    callTools(['tasks', {}]),
    callTools(['add_task', { title: 'Buy tea' }]),
    say('Added Buy tea.'),
  ]
  const { lane, created } = laneWith((_body, n) => script[n], { fallback: 'backup' })
  const { speech } = await lane.converse({ text: 'Check my calendar and tasks, then add buy tea.' })
  assert.equal(created.length, 1)
  assert.equal(speech, 'Added Buy tea.')
})

test('no switch after acting, on authentication failure, or once the backups run out', async () => {
  const acting = laneWith((_body, n) => [
    { status: 429 }, callTools(['add_task', { title: 'Buy tea' }]), { status: 429 },
  ][n], { fallback: 'sonnet,luna' })
  await acting.lane.converse({ text: 'add a task' })
  assert.equal(acting.created.length, 1)
  assert.deepEqual(acting.model.requests.map((r) => r.body.model), ['claude-haiku-5-5', 'sonnet', 'sonnet'])
  for (const status of [401, 429]) {
    const { lane, model } = laneWith(() => ({ status }), { fallback: 'backup' })
    assert.equal((await lane.converse({ text: 'hello' })).speech, SPEECH.error)
    assert.equal(model.requests.length, status === 401 ? 1 : 2)
  }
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
    const { lane } = laneWith((body, n) => (n === 0 ? callTools(['home_control', { domain: 'light', service: 'turn_on', entity_id: ['light.kitchen'] }]) : 'hang'), { capMs: 1000 })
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

// ---- answering on the speaker -------------------------------------------------

test('a hand-off says "On it." when the speaker will answer, and the phone line only when it cannot', async () => {
  const spoken = laneWith(() => callTools(['hand_off', { title: 'x' }]))
  assert.equal((await spoken.lane.converse({ text: 'research x', satelliteId: 'assist_satellite.voice_pe' })).speech, 'On it.')
  assert.doesNotMatch(SPEECH.handoff, /phone/)
  const phone = laneWith(() => callTools(['hand_off', { title: 'x' }]), { tools: { handoff: async () => ({ threadId: 'chat-2', speakBack: false }) } })
  assert.equal((await phone.lane.converse({ text: 'research x' })).speech, SPEECH.handoffPhone)
})

test('a follow-up from the same satellite goes to the same chat, once, before it expires', async () => {
  let clock = Date.parse('2026-11-26T12:00:00Z')
  const continued = []
  const { lane, model } = laneWith(() => say('It is a quiet evening.'), {
    now: () => clock,
    continueChat: async (input) => { continued.push(input) },
  })
  lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-7' })
  // Another satellite is a new request.
  assert.equal((await lane.converse({ text: 'hello', satelliteId: 'assist_satellite.kitchen' })).speech, 'It is a quiet evening.')
  assert.deepEqual(continued, [])
  const r = await lane.converse({ text: 'brown noise', satelliteId: 'assist_satellite.voice_pe' })
  assert.deepEqual(r, { speech: SPEECH.handoff, continueConversation: false })
  assert.deepEqual(continued, [{ threadId: 'chat-7', heard: 'brown noise', satellite: 'assist_satellite.voice_pe' }])
  const asked = model.requests.length
  // Used once: the next words are a new request.
  await lane.converse({ text: 'hello again', satelliteId: 'assist_satellite.voice_pe' })
  assert.equal(continued.length, 1)
  assert.equal(model.requests.length, asked + 1)
  // Expired: a new request too.
  lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-8' })
  clock += 60_000
  await lane.converse({ text: 'hello', satelliteId: 'assist_satellite.voice_pe' })
  assert.equal(continued.length, 1, 'too late to be his answer')
  // Armed while the question is said, then refreshed once it ends; a refresh for
  // another chat changes nothing, and a question never said is dropped.
  lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-10', ttlMs: 120_000 })
  clock += 100_000
  lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-11', ttlMs: 15_000, refresh: true })
  lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-10', ttlMs: 15_000, refresh: true })
  clock += 10_000
  await lane.converse({ text: 'yes', satelliteId: 'assist_satellite.voice_pe' })
  assert.deepEqual(continued.at(-1), { threadId: 'chat-10', heard: 'yes', satellite: 'assist_satellite.voice_pe' })
  assert.equal(lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-12', ttlMs: 120_000 }), true)
  assert.equal(lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-13', ttlMs: 120_000 }), false, 'another chat\'s question holds the satellite')
  assert.equal(lane.heldByOther({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-13' }), true, 'chat 13 asks nothing out loud there')
  assert.equal(lane.heldByOther({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-12' }), false)
  lane.cancelFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-12' })
  await lane.converse({ text: 'hello', satelliteId: 'assist_satellite.voice_pe' })
  assert.equal(continued.length, 2, 'a question never said takes no follow-up')
})

test('a follow-up that cannot reach its chat is answered by the lane as a new request', async () => {
  const { lane } = laneWith(() => say('It is a quiet evening.'), { continueChat: async () => { throw new Error('busy') } })
  lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-9' })
  assert.equal((await lane.converse({ text: 'hello', satelliteId: 'assist_satellite.voice_pe' })).speech, 'It is a quiet evening.')
})

test('the satellite\'s own LED ring is not a room light: left out of the prompt and refused', async () => {
  const before = fake.calls.length
  const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(['home_control', { domain: 'light', service: 'turn_on', entity_id: ['light.voice_pe_led_ring'] }]) : say('No.')))
  await lane.converse({ text: 'turn on the lights', satelliteId: 'assist_satellite.voice_pe' })
  assert.doesNotMatch(model.requests[0].body.messages[0].content, /led_ring/)
  assert.match(model.requests[0].body.messages[0].content, /light\.desk_lamp/, 'room lights still listed')
  assert.match(JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content).error, /not in the device list/)
  assert.equal(fake.calls.length, before)
})

const loopTitles = {
  'script.totem_brown_noise_on': 'Brown noise (loop)',
  'script.totem_rain_on': 'Rain (loop)',
  'script.totem_ocean_on': 'Ocean waves (loop)',
}
function playLoop({ entity_id }) {
  const title = loopTitles[entity_id]
  fake.setState(LOOP_PLAYER, title ? 'playing' : 'idle', { media_title: title, media_artist: 'Totem Home', volume_level: 0.3, is_volume_muted: false })
}

test('misheard commands play once, confirm the right track after HA catches up, and preserve the actual words', async (t) => {
  const before = fake.calls.length
  fake.setState(LOOP_PLAYER, 'playing', { media_title: 'A different track' })
  fake.onService('script.turn_on', (data) => { setTimeout(() => playLoop(data), 80) })
  t.after(() => fake.onService('script.turn_on', null))
  const { lane, model, store } = laneWith(() => say('Brown noise is playing.'))
  const heard = 'Played for brown noise'
  assert.equal((await lane.converse({ text: heard })).speech, SPEECH.ok)
  assert.equal(fake.states.get(LOOP_PLAYER).attributes.media_title, 'Brown noise (loop)')
  assert.equal(model.requests.length, 0)
  assert.deepEqual(fake.calls.slice(before), [{ domain: 'script', service: 'turn_on', data: { entity_id: 'script.totem_brown_noise_on' } }])
  assert.equal((await store.get(VOICE_THREAD_ID)).messages[0].content, heard)
})

test('only a whole sleep command bypasses the model', () => {
  for (const text of ['play for brown noise', 'Could you play brown noise, please?', 'put on the white noise', 'airplane noise']) {
    assert.equal(sleepCommand(text), 'brown_noise', text)
  }
  assert.equal(sleepCommand('Played for some rain sounds'), 'rain')
  assert.equal(sleepCommand('play ocean waves'), 'ocean')
  assert.equal(sleepCommand('turn off the brown noise'), 'stop')
  for (const text of ['noise', 'the noise', 'loud noise', 'played for noise', 'stop', 'Brown noise?', 'What is brown noise?', "Don't play brown noise", 'I played for brown noise', 'play Purple Rain',
    'play Brown Noise by the Acorns', 'play the brown noise track', 'play rain', 'set an alarm with brown noise', 'play rain sounds and turn on the lights',
    'play white noise for 10 minutes', 'can you tell me about brown noise?', 'stop playing my brown noise song']) {
    assert.equal(sleepCommand(text), null, text)
  }
})

test('a sound name can answer an open question without starting playback', async () => {
  const before = fake.calls.length
  const { lane } = laneWith((_body, n) => say(n ? 'Added.' : 'What should I put on your list?'))
  const conversationId = 'shopping'
  await lane.converse({ text: 'Add something to my list', conversationId })
  assert.equal((await lane.converse({ text: 'White noise machine', conversationId })).speech, 'Added.')
  assert.equal(fake.calls.length, before)
})

test('silent, wrong or unavailable playback never gets a spoken confirmation', async (t) => {
  fake.onService('script.turn_on', () => [])
  t.after(() => fake.onService('script.turn_on', null))
  const { lane, model } = laneWith(() => say('Okay.'), { capMs: 120 })
  for (const [state, attrs] of [
    ['playing', { is_volume_muted: true }], ['playing', { volume_level: 0 }], ['playing', { media_title: 'Rain (loop)' }],
    ['playing', { media_artist: 'Somebody Else' }], ['playing', { media_artist: null }], ['unavailable', {}], ['idle', {}],
  ] as const) {
    fake.setState(LOOP_PLAYER, state, { media_title: 'Brown noise (loop)', media_artist: 'Totem Home', is_volume_muted: false, volume_level: 0.3, ...attrs })
    assert.equal((await lane.converse({ text: 'play brown noise' })).speech, SPEECH.unconfirmed)
  }
  fake.setState(LOOP_PLAYER, 'playing')
  assert.equal((await lane.converse({ text: 'stop brown noise' })).speech, SPEECH.unconfirmed)
  assert.equal(model.requests.length, 0)
})

test('voice can verify the local file without its tags and keeps raw media URLs out of the read', async (t) => {
  fake.onService('script.turn_on', () => {
    fake.setState(LOOP_PLAYER, 'playing', { media_content_id: 'builtin://track//media/sleep-sounds/rain-loop.flac', media_title: null, media_artist: null })
  })
  t.after(() => fake.onService('script.turn_on', null))
  const { lane } = laneWith(() => say('Okay.'))
  assert.equal((await lane.converse({ text: 'play rain sounds' })).speech, SPEECH.ok)
  fake.setState(LOOP_PLAYER, 'playing', { media_content_id: 'https://speaker.test/signed-url' })
  const speaker = await home.readPlayer(LOOP_PLAYER)
  assert.equal(speaker.loop, undefined)
  assert.doesNotMatch(JSON.stringify(speaker), /signed-url|media_content_id/)
  fake.setState(LOOP_PLAYER, 'idle', { media_content_id: null })
})

test('put on a timer keeps the timer response', async () => {
  const { lane, reminders } = laneWith((_body, n) => n === 0
    ? callTools(['set_timer', { minutes: 5 }]) : say('Timer set.'))
  assert.equal((await lane.converse({ text: 'Put on a timer for five minutes' })).speech, 'Timer set.')
  assert.equal(reminders.length, 1)
})

test('a track with an artist must match both, and a generic transport control also waits for the speaker', async (t) => {
  const tools = { musicPlayer: () => 'media_player.voice_pe' }
  const name = 'Purple Rain by Prince'
  const track = ['play', { what: 'music', kind: 'track', query: name }]
  fake.onService('music_assistant.play_media', () => [])
  fake.onService('media_player.media_stop', () => [])
  t.after(() => {
    fake.onService('music_assistant.play_media', null)
    fake.onService('media_player.media_stop', null)
  })
  fake.setState('media_player.voice_pe', 'playing', { media_title: 'Purple Rain', media_artist: 'A cover band' })
  // What should be confirmed gets the lane's own cap; what never will gets a short one.
  const ask = async (call, capMs?) => {
    const { lane } = laneWith(() => callTools(call), { tools, capMs })
    return (await lane.converse({ text: 'play music' })).speech
  }
  assert.equal(await ask(track, 200), SPEECH.unconfirmed)
  fake.setState('media_player.voice_pe', 'playing', { media_artist: 'Prince' })
  assert.equal(await ask(track), SPEECH.ok)
  fake.setState('media_player.voice_pe', 'playing', { media_title: 'Purple Rain - Remastered 2015' })
  assert.equal(await ask(track), SPEECH.ok)
  fake.setState('media_player.voice_pe', 'playing', { media_artist: 'Prince & The Revolution' })
  assert.equal(await ask(track), SPEECH.ok)
  fake.setState('media_player.voice_pe', 'playing', { media_artist: 'The Beatles' })
  const artist = (query, capMs?) => ask(['play', { what: 'music', kind: 'artist', query }], capMs)
  assert.equal(await artist('Beatles'), SPEECH.ok)
  assert.equal(await artist('Beat', 200), SPEECH.unconfirmed)
  fake.setState('media_player.voice_pe', 'playing', { media_artist: 'Daft Punk, Pharrell Williams' })
  assert.equal(await artist('Daft Punk'), SPEECH.ok)
  fake.setState('media_player.voice_pe', 'playing', { media_title: 'Get Lucky (feat. Pharrell Williams & Nile Rodgers)' })
  assert.equal(await ask(['play', { what: 'music', kind: 'track', query: 'Get Lucky' }]), SPEECH.ok)
  assert.equal(await ask(['home_control', { domain: 'media_player', service: 'media_stop', entity_id: ['media_player.voice_pe'] }], 200), SPEECH.unconfirmed)
})

test('playback cannot be claimed by words alone or by starting the same script twice through different tools', async (t) => {
  const before = fake.calls.length
  const text = 'play my sleep mix'
  const ungrounded = laneWith(() => say('Brown noise is playing.'))
  assert.equal((await ungrounded.lane.converse({ text })).speech, SPEECH.unconfirmed)
  assert.equal((await ungrounded.lane.converse({ text: 'Played for my sleep mix' })).speech, SPEECH.unconfirmed)
  const question = 'There are two matches. Did you want the album or the artist?'
  const clarify = laneWith(() => say(question))
  assert.deepEqual(await clarify.lane.converse({ text: 'Play Daft Punk' }), { speech: question, continueConversation: true })
  assert.equal(fake.calls.length, before)
  const script = ['home_control', { domain: 'script', service: 'turn_on', entity_id: ['script.totem_brown_noise_on'] }]
  fake.onService('script.turn_on', () => { throw fakeError('unavailable', 'failed') })
  t.after(() => fake.onService('script.turn_on', null))
  const failed = laneWith((body, n) => n ? say('Okay.') : callTools(script, ['play', { what: 'brown_noise' }]))
  assert.equal((await failed.lane.converse({ text })).speech, SPEECH.unconfirmed)
  assert.equal(failed.model.requests.length, 1)
  assert.equal(fake.calls.length, before + 1)
})

test('play: brown noise through its script, music through Music Assistant, stop both', async (t) => {
  fake.onService('script.turn_on', playLoop)
  fake.onService('music_assistant.play_media', ({ entity_id, media_id }) => {
    fake.setState(entity_id, 'playing', { media_title: media_id, media_artist: media_id })
  })
  t.after(() => {
    fake.onService('script.turn_on', null)
    fake.onService('music_assistant.play_media', null)
  })
  const tools = { musicPlayer: () => 'media_player.voice_pe' }
  const run = async (args) => {
    const before = fake.calls.length
    const { lane, model } = laneWith((body, n) => (n === 0 ? callTools(['play', args]) : say('Okay.')), { tools })
    const r = await lane.converse({ text: 'play', satelliteId: 'assist_satellite.voice_pe' })
    const tool = model.requests[1] ? JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content) : null
    return { r, calls: fake.calls.slice(before), tool }
  }
  let out = await run({ what: 'brown_noise' })
  assert.deepEqual(out.calls, [{ domain: 'script', service: 'turn_on', data: { entity_id: 'script.totem_brown_noise_on' } }])
  assert.equal(out.r.speech, 'Okay.', 'a control is answered without a second model call')
  out = await run({ what: 'music', query: 'brown noise', kind: 'track' })
  assert.deepEqual(out.calls, [{ domain: 'script', service: 'turn_on', data: { entity_id: 'script.totem_brown_noise_on' } }])
  out = await run({ what: 'music', query: 'Daft Punk', kind: 'artist' })
  assert.equal(out.r.speech, SPEECH.ok)
  assert.deepEqual(out.calls, [{ domain: 'music_assistant', service: 'play_media', data: { entity_id: 'media_player.voice_pe', media_id: 'Daft Punk', media_type: 'artist', enqueue: 'replace' } }])
  for (const query of ['background noise', 'white noise', 'airplane noise', 'sleep sounds']) {
    out = await run({ what: 'music', query, kind: 'track' })
    assert.deepEqual(out.calls, [{ domain: 'script', service: 'turn_on', data: { entity_id: 'script.totem_brown_noise_on' } }], query)
  }
  for (const [args, script] of [[{ what: 'rain' }, 'script.totem_rain_on'], [{ what: 'ocean' }, 'script.totem_ocean_on'],
    [{ what: 'music', query: 'rain sounds', kind: 'track' }, 'script.totem_rain_on'], [{ what: 'music', query: 'ocean waves', kind: 'playlist' }, 'script.totem_ocean_on']] as const) {
    out = await run(args)
    assert.deepEqual(out.calls, [{ domain: 'script', service: 'turn_on', data: { entity_id: script } }], JSON.stringify(args))
  }
  out = await run({ what: 'music', query: 'Purple Rain', kind: 'track' })
  assert.equal(out.calls[0].data.media_id, 'Purple Rain', 'a song is a song')
  out = await run({ what: 'music', query: 'Make Some Noise', kind: 'track' })
  assert.equal(out.calls[0].data.media_id, 'Make Some Noise', 'a song is a song')
  // The loop left repeat-one on, which Music Assistant keeps for the next queue: it is turned off.
  fake.setState('media_player.voice_pe', 'playing', { repeat: 'one' })
  for (let i = 0; i < 100 && (await home.getState('media_player.voice_pe'))?.attrs?.repeat !== 'one'; i++) await new Promise((r) => setTimeout(r, 10))
  out = await run({ what: 'music', query: 'Daft Punk', kind: 'artist' })
  assert.deepEqual(out.calls.map((c) => `${c.domain}.${c.service} ${c.data.repeat ?? ''}`.trim()), ['music_assistant.play_media', 'media_player.repeat_set off'])
  out = await run({ what: 'stop' })
  assert.equal(out.r.speech, SPEECH.ok)
  assert.deepEqual(out.calls.map((c) => `${c.domain}.${c.service}`).sort(), ['media_player.media_stop', 'script.turn_on'])
  fake.setState('media_player.voice_pe', 'unavailable', {})
  fake.setState(LOOP_PLAYER, 'playing', {})
  out = await run({ what: 'stop' })
  assert.equal(out.r.speech, SPEECH.ok)
  assert.deepEqual(out.calls.map((c) => c.service), ['turn_on'])
  fake.setState('media_player.voice_pe', 'idle', {})
  // No player for the room: said plainly, nothing sent.
  const before = fake.calls.length
  const none = laneWith((body, n) => (n === 0 ? callTools(['play', { what: 'music', query: 'jazz' }]) : say('No player.')))
  assert.equal((await none.lane.converse({ text: 'play jazz' })).speech, SPEECH.noPlayer)
  assert.equal(none.model.requests.length, 1)
  assert.equal(fake.calls.length, before)
  // Stop past the deadline: the state reads happen, the calls do not.
  const late = createVoiceTools({ home, musicPlayer: () => 'media_player.voice_pe' })
  const ac = new AbortController()
  ac.abort()
  const r: any = await late.call({ name: 'play', arguments: JSON.stringify({ what: 'stop' }) }, { signal: ac.signal })
  assert.equal(r.late, true, JSON.stringify(r))
  assert.equal(fake.calls.length, before)
})

test('dev_status answers from T3 Code, the Dev tab and runs, with no hand-off', async () => {
  const devStatus = createDevStatus({
    listThreads: async () => ({ unreachable: [], threads: [
      { title: 'Voice speak back', status: 'running', settled: false, openPullRequestCount: 1 },
      { title: 'Fix the deploy', status: 'waiting', settled: false },
      { title: 'Old one', status: 'running', settled: true },
    ] }),
    runs: async () => [{ title: 'ORCH tasks', waitingOnEthan: ['merge #12'] }, { title: 'done', archived: true, waitingOnEthan: ['x'] }],
    pulls: async () => ({ repos: [{ repo: 'owner/app', prs: [{ title: 'Add play', checks: 'passing' }, { title: 'WIP', draft: true }] }] }),
  })
  const { lane, model, handoffs } = laneWith((body, n) => (n === 0 ? callTools(['dev_status', {}]) : say('Two threads, one waiting on you.')), { tools: { devStatus } })
  assert.equal((await lane.converse({ text: 'check on my threads and PRs' })).speech, 'Two threads, one waiting on you.')
  assert.deepEqual(handoffs, [])
  const tool = JSON.parse(model.requests[1].body.messages.find((m) => m.role === 'tool').content)
  assert.deepEqual(tool.threads, [{ title: 'Fix the deploy', state: 'waiting on you' }, { title: 'Voice speak back', state: 'running', openPullRequests: 1 }])
  assert.deepEqual(tool.pullRequests, [{ repo: 'app', title: 'Add play', checks: 'passing' }])
  assert.deepEqual(tool.runs, [{ run: 'ORCH tasks', needs: ['merge #12'] }])
  assert.equal(tool.unreadable, undefined)
})

test('short thread requests read linked machines directly, even if the model is down', async () => {
  const calls = []
  const finder = createT3ThreadFinder({
    call: async (tool, args) => {
      if (tool === 't3_environment_links') return { structuredContent: { links: [{ environmentId: 'desk' }, { environmentId: 'offline' }] } }
      calls.push(args)
      if (args.environmentId === 'offline') return new Promise(() => {})
      return { structuredContent: { threads: args.environmentId ? [
        { threadId: 'work', title: 'Fix the deploy', status: 'waiting' },
        { threadId: 'more', title: 'New chat', status: 'running' },
      ] : [
        { threadId: 'more', title: 'Local work', status: 'running' },
        { threadId: 'work', title: 'Fix the deploy', status: 'running' },
      ] } }
    },
  })
  let pulls = 0
  const devStatus = createDevStatus({ listThreads: finder.listThreads, timeoutMs: 150, pulls: async () => { pulls++ } })
  const { lane, model } = laneWith(() => ({ status: 429 }), { tools: { devStatus } })
  for (const text of ['my threads', 'Check out my threads, please', 'Hey, can you check on my T3 Code threads?']) {
    const { speech } = await lane.converse({ text })
    assert.match(speech, /2 running and 1 waiting on you/)
    assert.match(speech, /Fix the deploy/)
    assert.match(speech, /check every thread/)
  }
  assert.equal(calls.length, 9)
  assert.ok(calls.every((a) => a.settled === false && !a.includeSubagents && a.statuses.join() === 'running,waiting'))
  assert.equal(pulls, 0)
  assert.equal(model.requests.length, 0)
})

test('a failed thread read is distinct from an empty list', async () => {
  for (const unreadable of [[], ['T3 Code']]) {
    const { lane } = laneWith(() => say('unused'), { tools: { devStatus: async () => ({ unreadable, threads: [] }) } })
    const { speech } = await lane.converse({ text: 'check my threads' })
    assert.match(speech, unreadable.length ? /couldn't check/ : /No threads/)
  }
})

test('dev_status: a slow or missing source costs only its own part', async () => {
  const status = createDevStatus({ listThreads: () => new Promise(() => {}), pulls: async () => { throw new Error('gh signed out') }, timeoutMs: 50 })
  const started = Date.now()
  const s: any = await status()
  assert.ok(Date.now() - started < 3000) // the default timeout is 3.5 s
  assert.deepEqual(s.unreadable.sort(), ['T3 Code', 'pull requests'])
  assert.deepEqual(s.runs, [])
  assert.deepEqual((await createDevStatus({})()).unreadable, ['T3 Code'])
  const partial: any = await createDevStatus({ pulls: async () => ({ repos: [{ repo: 'owner/app', prs: [] }, { repo: 'owner/site', prs: [], error: 'gh: HTTP 502' }] }) })()
  assert.ok(partial.unreadable.includes('pull requests in site'), 'a repo the Dev tab could not read is not "no pull requests"')
  // An already-stopped request asks nothing and waits for nothing.
  const ac = new AbortController()
  ac.abort()
  let asked = 0
  const stopped: any = await createDevStatus({ listThreads: () => new Promise(() => { asked += 1 }), timeoutMs: 10_000 })({ signal: ac.signal })
  assert.ok(stopped.unreadable.includes('T3 Code'), 'answered at once, not after the 10 s deadline')
  assert.ok(asked <= 1)
})

test('hand-offs run on Opus, on Sonnet once Opus is spent, and Codex on its own model', () => {
  assert.equal(handoffModel({ driver: 'claude', usage: null }), HANDOFF_MODEL)
  const spent = { meters: [{ key: 'seven_day_opus', label: '7-day Opus', usedPct: 100, remainingPct: 0 }] }
  assert.equal(opusSpent(spent), true)
  assert.equal(handoffModel({ driver: 'claude', usage: spent }), HANDOFF_FALLBACK_MODEL)
  assert.equal(opusSpent({ meters: [{ key: 'seven_day_opus', label: '7-day Opus', usedPct: 100 }] }), true, 'no remaining figure: read from used')
  assert.equal(opusSpent({ meters: [{ key: 'seven_day_opus', label: '7-day Opus', usedPct: 60, remainingPct: 40 }] }), false)
  assert.equal(opusSpent({ meters: [{ key: 'five_hour', label: '5-hour', remainingPct: 0 }] }), false, 'only an Opus meter says Opus is spent')
  assert.equal(handoffModel({ driver: 'codex', usage: spent }), null)
  // CLIProxy logins carry no home, so the account has no row of its own: the pool decides.
  const login = (left, more = {}) => ({ backend: 'claude', source: 'cliproxy', state: 'ok', meters: [{ key: 'seven_day_opus', label: '7-day Opus', remainingPct: left }], ...more })
  assert.equal(handoffModel({ driver: 'claude', accounts: [login(0), login(0), { backend: 'codex', meters: [] }] }), HANDOFF_FALLBACK_MODEL)
  assert.equal(handoffModel({ driver: 'claude', accounts: [login(0), login(30)] }), HANDOFF_MODEL, 'one login with Opus left')
  assert.equal(handoffModel({ driver: 'claude', accounts: [login(0), login(80, { state: 'disabled' })] }), HANDOFF_FALLBACK_MODEL, 'a login the proxy cannot route to does not count')
  assert.equal(handoffModel({ driver: 'claude', accounts: [login(0), login(80, { source: 'local' })] }), HANDOFF_FALLBACK_MODEL, 'nor does a local account')
  assert.equal(handoffModel({ driver: 'claude', accounts: [{ backend: 'claude', source: 'cliproxy', meters: [] }] }), HANDOFF_MODEL, 'no Opus meter anywhere: Opus')
})

test('Markdown is spoken as plain sentences', () => {
  assert.equal(plainSpeech('## Top pick\n\n- **Midea Cube**, 50 pints\n- [Frigidaire](https://x.y/z) `FFAP5033W1`\n\n```js\nx()\n```'), 'Top pick. Midea Cube, 50 pints. Frigidaire FFAP5033W1.')
  assert.equal(plainSpeech('| Model | dB |\n|---|---|\n| Midea | 42 |'), 'Model, dB. Midea, 42.')
  assert.equal(plainSpeech('Run `snake_case` here.\n\n```sh\nnever closed'), 'Run snake case here.')
  assert.equal(firstSentences('It costs 3.5 dollars. It is quiet. It is cheap.', 30), 'It costs 3.5 dollars.')
})

test('a short reply is said as it is; a long one condensed, or cut with "The details are in Totem."', async () => {
  assert.equal(await spokenAnswer('The kettle is the **Fellow Stagg**.'), 'The kettle is the Fellow Stagg.')
  const long = `## Findings\n\n${Array.from({ length: 12 }, (_, i) => `- Option ${i + 1} is a reasonable choice for the bedroom.`).join('\n')}`
  const condensed = await spokenAnswer(long, { condense: async () => 'The Midea Cube is the quietest at 42 decibels.' })
  assert.equal(condensed, `The Midea Cube is the quietest at 42 decibels. ${DETAILS}`)
  const asked = await spokenAnswer(long, { condense: async () => 'Do you want the cheaper one or the quieter one?' })
  assert.equal(asked, 'Do you want the cheaper one or the quieter one?', 'a question keeps its question mark')
  const cut = await spokenAnswer(long, { condense: async () => { throw new Error('model down') } })
  assert.ok(cut.endsWith(DETAILS) && cut.length < 500, cut)
  assert.doesNotMatch(cut, /[#*]/)
})

test('his spoken answer picks an option by name, most of its words, or its place', () => {
  const options = [{ label: 'Spotify' }, { label: 'Brown noise' }, { label: 'Nothing for now' }]
  assert.equal(matchOption('brown noise please', options), 1)
  assert.equal(matchOption('play spotify', options), 0)
  assert.equal(matchOption('the second one', options), 1)
  assert.equal(matchOption('the last one', options), 2)
  assert.equal(matchOption('nothing', options), 2)
  assert.equal(matchOption('something else entirely', options), -1)
  assert.equal(matchOption("don't play brown noise", options), -1, 'a negation never picks the option it names')
  assert.equal(matchOption('not spotify', options), -1)
  assert.deepEqual(matchOptions('spotify and brown noise', options), [0, 1])
  assert.deepEqual(matchOptions('brown noise', [{ label: 'Noise' }, { label: 'Brown noise' }]), [1], 'a longer label is not also the shorter one inside it')
  assert.deepEqual(matchOptions('not spotify', options), [])
  const tokyo = [{ label: 'Tokyo' }, { label: 'Tokyo 東京' }]
  assert.deepEqual(matchOptions('Tokyo 東京', tokyo, 1), [1], 'HA\'s exact match takes its words; nothing else is read into them')
  assert.deepEqual(matchOptions('Tokyo 東京', tokyo), [1], 'letters outside English count as words')
  assert.deepEqual(matchOptions('spotify and brown noise', options, 1), [0, 1], 'HA matched one; the rest of what he said names another')
  assert.equal(questionSpeech({ question: 'What should I play?', options }), 'What should I play: Spotify, Brown noise or Nothing for now?')
})

test('speak-back: announce, listen on a question, and fall back on failure, silence or quiet hours', async () => {
  let quiet = false
  const sb = createSpeakBack({ home, homeReady: () => true, quiet: () => quiet })
  let before = fake.calls.length
  let r: any = await sb.answer({ satellite: 'assist_satellite.voice_pe', text: 'Here is **what** I found.' })
  assert.equal(r.spoken, true)
  assert.deepEqual(fake.calls.slice(before), [{ domain: 'assist_satellite', service: 'announce', data: { entity_id: 'assist_satellite.voice_pe', message: 'Here is what I found.', preannounce: false } }])
  // A question: the follow-up is armed before it is said and settled after.
  const marks = []
  const followUp = { arm: (id) => { marks.push(`arm ${id}`) }, done: (id, ok) => { marks.push(`done ${id} ${ok}`) } }
  r = await sb.answer({ satellite: 'assist_satellite.voice_pe', text: 'Spotify or brown noise?', followUp })
  assert.deepEqual([r.spoken, r.listening, r.satellite], [true, true, 'assist_satellite.voice_pe'])
  assert.equal(fake.calls.at(-1).service, 'start_conversation')
  assert.deepEqual(marks, ['arm assist_satellite.voice_pe', 'done assist_satellite.voice_pe true'])
  // The satellite held by another chat's question: this one goes to the phone, unsaid.
  before = fake.calls.length
  r = await sb.answer({ satellite: 'assist_satellite.voice_pe', text: 'Which one?', followUp: { arm: () => false, done: () => {} } })
  assert.deepEqual([r.spoken, r.reason], [false, 'busy'])
  assert.equal(fake.calls.length, before)
  // No satellite named (typed in the Assist app): nothing is said anywhere.
  before = fake.calls.length
  assert.equal((await sb.answer({ text: 'Done.' })).reason, 'no_satellite')
  assert.equal(fake.calls.length, before)
  fake.onService('assist_satellite.start_conversation', () => { throw fakeError('home_assistant_error', 'offline') })
  try {
    marks.length = 0
    r = await sb.answer({ satellite: 'assist_satellite.voice_pe', text: 'Which one?', followUp })
    assert.deepEqual([r.spoken, r.reason], [false, 'speak_failed'])
    assert.deepEqual(marks, ['arm assist_satellite.voice_pe', 'done assist_satellite.voice_pe false'], 'a question never said drops its follow-up')
  } finally {
    fake.onService('assist_satellite.start_conversation', null)
  }
  quiet = true
  assert.deepEqual(await sb.answer({ satellite: 'assist_satellite.voice_pe', text: 'Done.', ranMs: LONG_RUN_MS + 1 }), { spoken: false, reason: 'quiet' })
  assert.equal((await sb.answer({ satellite: 'assist_satellite.voice_pe', text: 'Done.', ranMs: 1000 })).spoken, true, 'a quick answer is said even in quiet hours')
  assert.equal(await sb.available(null), false)
  assert.equal(await sb.available('media_player.voice_pe'), false, 'only a satellite')
  assert.equal(await sb.available('assist_satellite.voice_pe'), true)
  assert.equal((await createSpeakBack({ home, homeReady: () => false }).answer({ satellite: 'assist_satellite.voice_pe', text: 'x' })).spoken, false)
})

test('a chat question is asked out loud, asked again once, and left to the phone after two silences', async () => {
  const sb = createSpeakBack({ home, homeReady: () => true })
  const q = [{ id: 'q1', question: 'What should I play?', options: [{ label: 'Spotify' }, { label: 'Brown noise' }] }]
  const before = fake.calls.length
  fake.heard.push({ id: '1', sentence: 'brown noise' })
  assert.deepEqual(await sb.askQuestions('assist_satellite.voice_pe', q), { q1: ['Brown noise'] })
  const asked = fake.calls.slice(before)
  assert.equal(asked.length, 1)
  assert.equal(asked[0].service, 'ask_question')
  assert.equal(asked[0].data.question, 'What should I play: Spotify or Brown noise?')
  assert.deepEqual(asked[0].data.answers, [{ id: '0', sentences: ['Spotify'] }, { id: '1', sentences: ['Brown noise'] }])
  // Nothing heard, then his answer in his own words: matched to the option.
  fake.heard.push('', 'the first one')
  assert.deepEqual(await sb.askQuestions('assist_satellite.voice_pe', q), { q1: ['Spotify'] })
  assert.match(fake.calls.at(-1).data.question, /^Sorry, I didn't catch that\./)
  // An answer that is none of the options goes to the chat as he said it.
  fake.heard.push('surprise me')
  assert.deepEqual(await sb.askQuestions('assist_satellite.voice_pe', q), { q1: ['surprise me'] })
  // Two silences: null, so the bridge pushes the question to the phone.
  fake.heard.push('', '')
  assert.equal(await sb.askQuestions('assist_satellite.voice_pe', q), null)
  // HA's no_answer is silence too: asked again, not given up.
  fake.heard.push(null, 'spotify')
  assert.deepEqual(await sb.askQuestions('assist_satellite.voice_pe', q), { q1: ['Spotify'] })
  // Several choices at once.
  fake.heard.push('spotify and brown noise')
  assert.deepEqual(await sb.askQuestions('assist_satellite.voice_pe', [{ ...q[0], multiSelect: true }]), { q1: ['Spotify', 'Brown noise'] })
  // Stopped (answered on screen meanwhile): nothing more is asked.
  const ac = new AbortController()
  ac.abort()
  const n = fake.calls.length
  assert.equal(await sb.askQuestions('assist_satellite.voice_pe', q, { signal: ac.signal }), null)
  assert.equal(fake.calls.length, n)
  fake.heard.length = 0
  // Only a satellite can be asked.
  await assert.rejects(home.askQuestion('media_player.voice_pe', 'x?'), (e: any) => e.status === 400)
})

test('a read-back with set answers: what HA heard, asked again once on silence, null when nothing came', async () => {
  const sb = createSpeakBack({ home, homeReady: () => true })
  const choices = [{ id: 'yes', sentences: ['yes'] }, { id: 'no', sentences: ['no'] }]
  const before = fake.calls.length
  fake.heard.push({ id: 'yes', sentence: 'yes' })
  assert.deepEqual(await sb.hearAnswer('assist_satellite.voice_pe', 'Shall I start it?', choices), { id: 'yes', sentence: 'yes' })
  const asked = fake.calls.slice(before)
  assert.equal(asked[0].service, 'ask_question')
  assert.deepEqual(asked[0].data.answers, choices)
  fake.heard.push('', 'yes')
  assert.equal((await sb.hearAnswer('assist_satellite.voice_pe', 'Shall I start it?', choices)).sentence, 'yes')
  fake.heard.push('', '')
  assert.equal(await sb.hearAnswer('assist_satellite.voice_pe', 'Shall I start it?', choices), null)
  fake.heard.push(null, null)
  assert.equal(await sb.hearAnswer('assist_satellite.voice_pe', 'Shall I start it?', choices), null)
  assert.equal(await sb.hearAnswer(null, 'Shall I start it?', choices), null)
  fake.heard.length = 0
})

test('one question at a time per speaker: a second ask, read-back or spoken follow-up waits its turn', async () => {
  let answerIt
  const asked = []
  const services = []
  const stub = {
    getState: async (id) => ({ entity_id: id, state: 'idle' }),
    askQuestion: (id, question) => { asked.push(question); return new Promise((resolve) => { answerIt = resolve }) },
    callService: async (call) => { services.push(call.service); return {} },
  }
  const sb = createSpeakBack({ home: stub as any, homeReady: () => true })
  const SAT = 'assist_satellite.voice_pe'
  const choices = [{ id: 'yes', sentences: ['yes'] }]
  const first = sb.hearAnswer(SAT, 'Shall I start it?', choices)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(sb.asking(SAT), true)
  // A chat's questions, another read-back and a reply ending in a question are all refused meanwhile.
  const busy = []
  assert.equal(await sb.askQuestions(SAT, [{ id: 'q1', question: 'Which?', options: [] }], { onBusy: () => busy.push('ask') }), null)
  assert.equal(await sb.hearAnswer(SAT, 'Send it?', choices, { onBusy: () => busy.push('hear') }), null)
  assert.deepEqual(busy, ['ask', 'hear'], 'refused as busy, not as silence')
  const marks = []
  assert.deepEqual(await sb.answer({ satellite: SAT, text: 'Which one?', followUp: { arm: (id) => { marks.push(id) }, done: () => {} } }), { spoken: false, reason: 'busy' })
  assert.deepEqual(marks, [], 'no follow-up armed')
  assert.deepEqual(asked, ['Shall I start it?'], 'nothing else was asked on the speaker')
  // A plain announcement is not a question and still goes out.
  assert.equal((await sb.answer({ satellite: SAT, text: 'Done.' })).spoken, true)
  // A flow's own announcement ("Started.") holds the speaker, so it waits too.
  assert.equal(await sb.say(SAT, 'Started.', { exclusive: true }), false)
  answerIt({ id: 'yes', sentence: 'yes' })
  assert.deepEqual(await first, { id: 'yes', sentence: 'yes' })
  assert.equal(sb.asking(SAT), false, 'released once answered')
  const next = sb.hearAnswer(SAT, 'Again?', choices)
  await new Promise((resolve) => setImmediate(resolve))
  answerIt(null)  // silence: asked once more
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(sb.asking(SAT), true, 'still held while it asks again')
  answerIt(null)
  assert.equal(await next, null)
  assert.equal(sb.asking(SAT), false, 'released after silence too')
  // Each ask checks first: once the flow may no longer ask (quiet hours came), no retry goes out.
  let may = true
  const before = asked.length
  const hushed = sb.hearAnswer(SAT, 'Shall I?', choices, { mayAsk: () => may })
  await new Promise((resolve) => setImmediate(resolve))
  may = false
  answerIt(null)
  assert.equal(await hushed, null)
  assert.equal(asked.length - before, 1, 'asked once, never again')
  assert.equal(await sb.hearAnswer(SAT, 'Shall I?', choices, { mayAsk: () => false }), null)
  assert.equal(asked.length - before, 1, 'nothing asked at all')
  assert.equal(await sb.say(SAT, 'Started.', { exclusive: true }), true, 'free again')
  // `when` is asked once the speaker is held: false says nothing and frees it.
  assert.equal(await sb.say(SAT, 'Started.', { exclusive: true, when: () => false }), false)
  assert.equal(sb.asking(SAT), false)
  // Each answer is reported as it is heard, before the next question is asked.
  const order = []
  const many = sb.askQuestions(SAT, [{ id: 'a', question: 'One?', options: [] }, { id: 'b', question: 'Two?', options: [] }], { onAnswer: () => order.push('answer') })
  await new Promise((resolve) => setImmediate(resolve))
  order.push('asked')
  answerIt({ id: null, sentence: 'first' })
  await new Promise((resolve) => setImmediate(resolve))
  order.push('asked')
  answerIt({ id: null, sentence: 'second' })
  assert.deepEqual(await many, { a: ['first'], b: ['second'] })
  assert.deepEqual(order, ['asked', 'answer', 'asked', 'answer'])
})

test('voice scoping runs Claude with read tools only, none of the account\'s launch arguments, and only a clean finish on the model it named', () => {
  const src = readFileSync(new URL('../../bridge.ts', import.meta.url), 'utf8')
  assert.match(src, /const READ_TOOLS_CLAUDE_ARGS = Object\.freeze\(\['--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--no-session-persistence', '--settings', '\{"disableAllHooks":true\}'\]\)/)
  assert.match(src, /if \(readTools\) readOnly = true/)
  assert.match(src, /else if \(readTools\) args\.push\(\.\.\.READ_TOOLS_CLAUDE_ARGS\)/)
  assert.match(src, /if \(!readTools\) args\.push\(\.\.\.splitLaunchArgs\(account\.config\.launchArgs\)\)/)
  assert.match(src, /if \(options\.readTools && \(res\.timedOut \|\| res\.code !== 0\)\) throw/)
  assert.match(src, /if \(options\.exactModel && choice\.model && bareModelId\(choice\.model\) !== bareModelId\(opts\.model\)\)/)
  const scope = src.match(/const voiceScope = async \(prompt\) => runAgent\(prompt, 'revise', \{([^}]*)\}\)/)
  assert.ok(scope, 'the scoping call is where it was')
  assert.match(src, /scope: voiceScope,/)
  for (const flag of ['model: SCOPE_MODEL', "effort: 'high'", 'readOnly: true', 'readTools: true', 'noFallback: true', 'exactModel: true']) assert.ok(scope[1].includes(flag), flag)
  // A small fix's review: the same runner with no tools at all (the diff is in the prompt).
  const review = src.match(/const voiceMergeReview = async \(prompt\) => runAgent\(prompt, 'revise', \{([^}]*)\}\)/)
  assert.ok(review, 'the review call is where it was')
  assert.match(src, /review: voiceMergeReview,/)
  for (const flag of ['model: SCOPE_MODEL', 'readOnly: true', 'readTools: true', 'toolless: true', 'noFallback: true', 'exactModel: true']) assert.ok(review[1].includes(flag), flag)
  // toolless wins over read tools, and the clean-finish rule still holds.
  assert.match(src, /if \(toolless\) args\.push\(\.\.\.TOOLLESS_CLAUDE_ARGS\)\n\s*else if \(readTools\)/)
  // …and keeps their hooks off and their session unsaved.
  assert.match(src, /if \(toolless && readTools\) args\.push\('--no-session-persistence', '--settings', '\{"disableAllHooks":true\}'\)/)
  // A fixed path, so the deny rule on it always covers it.
  assert.match(src, /file: join\(HERE, 'data', 'voice-merges\.json'\),/)
  assert.doesNotMatch(src, /HOME_VOICE_MERGES_FILE/)
})

test('a question keeps the speaker listening, also with one line to him after it', async () => {
  for (const t of ['Which room?', 'Which game? A team name is enough.', 'Which game do you mean? If you tell me the teams or the sport, I can look.', "What is it? If it's a reminder in 30 minutes, I can set one for you.", "All the lights, or something else? Let me know and I'll take care of it."]) assert.equal(asksHim(t), true, t)
  for (const t of ['Why did the scarecrow win an award? Because he was outstanding in his field.', "Why did the man fall into the well? Because he couldn't see well enough.", 'It is 40 degrees.', 'Rain? Yes, at 3. Take your coat.', 'Okay.']) assert.equal(asksHim(t), false, t)
  const { lane } = laneWith(() => say('Which game do you mean? Tell me the teams.'))
  assert.equal((await lane.converse({ text: 'what is the score' })).continueConversation, true)
  const story = laneWith(() => say('"Are you the moon?" asked the fox. "I can be," it said, and they slept.'))
  assert.equal((await story.lane.converse({ text: 'tell me a story about a fox' })).continueConversation, false)
})

test('the last exchanges on the speaker, with what a hand-off answered later', async () => {
  const at = Date.parse('2026-12-31T12:00:00Z')
  const spoken = (content, createdAt) => ({ role: 'user', content, createdAt, handoff: 'voice' })
  const chats: any = { 'chat-1': { messages: [
    spoken('mark my habits', at - 59_000), { role: 'assistant', content: 'Marked them.' },
    spoken('and Spanish', at - 40_000), { role: 'assistant', content: 'That too.' },
    { role: 'user', content: 'what did the doctor write?', createdAt: at }, { role: 'assistant', content: 'Private.' },
  ] } }
  const threads = { get: async (id) => chats[id] || null, update: async (id, fn, { create }: any = {}) => { chats[id] ||= create; fn(chats[id]) } }
  let clock = at - 30 * 3_600_000
  const chat = createVoiceChat({ threads, now: () => clock })
  assert.deepEqual(await chat.recent(), [], 'no Voice chat yet')
  await chat.append({ heard: 'yesterday', said: 'Old.' })
  clock = at - 60_000
  await chat.append({ heard: 'mark my habits', said: 'On it.', handoffThreadId: 'chat-1' })
  await chat.note({ said: 'Started a thread.' })
  await chat.append({ heard: 'thanks', said: 'Okay.', handoffThreadId: 'gone' })
  await chat.append({ heard: 'and Spanish', said: 'On it.', handoffThreadId: 'chat-1' })
  clock = at
  assert.deepEqual(await chat.recent(), [
    { at: '2026-12-31T11:59:00.000Z', heard: 'mark my habits', said: 'On it.', later: 'Marked them.' },
    { at: '2026-12-31T11:59:00.000Z', heard: 'thanks', said: 'Okay.' },
    { at: '2026-12-31T11:59:00.000Z', heard: 'and Spanish', said: 'On it.', later: 'That too.' },
  ])
  assert.deepEqual((await chat.recent({ limit: 1 })).map((t) => t.heard), ['and Spanish'])
})

test('it looks back on what was said for an answer, and never acts on it', async () => {
  const saidEarlier = async () => [
    { at: '2026-11-25T20:05:00Z', heard: 'turn off the bedroom lamp', said: 'Okay.' },
    { at: '2026-11-26T09:12:00Z', heard: 'who won\nthe game', said: 'On it.', later: 'The Cavs, by six.' },
  ]
  const call = (name, args = {}) => callTools([name, args])
  let sent
  const asked = laneWith((body, i) => {
    if (i === 0) return call('said_earlier')
    sent = JSON.parse(body.messages.at(-1).content)
    return say('The Cavs won by six.')
  }, { tools: { saidEarlier } })
  assert.equal((await asked.lane.converse({ text: 'who won that game I asked about' })).speech, 'The Cavs won by six.')
  assert.deepEqual(sent.exchanges, [
    { when: '2026-11-25 8:05 PM', he_said: 'turn off the bedroom lamp', totem_said: 'Okay.' },
    { when: 'today 9:12 AM', he_said: 'who won the game', totem_said: 'On it.', totem_said_later: 'The Cavs, by six.' },
  ])

  // Looking back never decides what to switch: the call is refused and it asks him.
  const acts = [['home_control', { domain: 'light', service: 'turn_on', entity_id: ['light.bedroom'] }], ['play', { what: 'brown_noise' }], ['set_alarm', { times: ['07:00'] }], ['cancel_alarms', {}], ['set_timer', { minutes: 5 }], ['cancel_timer', {}], ['t3_thread', { action: 'start' }], ['remind', { title: 'x', at: '2026-11-27T09:00' }], ['add_task', { title: 'x' }], ['hand_off', {}]]
  for (const [name, args] of acts as [string, any][]) {
    let refusal
    const act = laneWith((body, i) => {
      if (i === 0) return call('said_earlier')
      if (i === 1) return call(name, args)
      refusal = JSON.parse(body.messages.at(-1).content)
      return say('Nothing shows which one he means, so I will ask. Do you mean the bedroom lamp?')
    }, { tools: { saidEarlier, t3Threads: async () => assert.fail('started a thread') } })
    const out = await act.lane.converse({ text: 'do that again' })
    assert.deepEqual([out.speech, out.continueConversation], ['Do you mean the bedroom lamp?', true], name)
    assert.match(refusal?.error || '', /^Not from what was said earlier/, name)
    // The model claims it, never answers, or asks for both at once: nothing is done and he is asked.
    for (const claim of ['Done.', 'Timer set.', 'Playing Miles Davis.', 'Alarm set for 7 AM. Anything else?', null]) {
      const liar = laneWith((_b, i) => (i === 0 ? callTools(['said_earlier', {}], [name, args]) : claim ? say(claim) : call(name, args)), { tools: { saidEarlier, saveMemory: async () => assert.fail('saved'), t3Threads: async () => assert.fail('started a thread') } })
      const said = await liar.lane.converse({ text: 'do that again' })
      assert.deepEqual([said.speech, said.continueConversation], [SPEECH.whatToDo, true], `${name}: ${claim}`)
      assert.deepEqual([liar.handoffs, liar.reminders, liar.created], [[], [], []], name)
    }
  }
  // Nothing tried, and claimed all the same.
  const idle = laneWith((_b, i) => (i === 0 ? call('said_earlier') : say('Done.')), { tools: { saidEarlier } })
  assert.equal((await idle.lane.converse({ text: 'do that again' })).speech, SPEECH.whatToDo)
  for (const [text, reply] of [['do that thing I asked you about', 'Done. Would you like anything else?'], ['do that again', "I've set the timer. Need another one?"],
    ['Do what I asked you about', 'Done. Would you like anything else?'], ['Hey Totem, can you play what I asked for last night', 'It is playing now.'], ['set the timer again', 'Would you like me to cancel the timer I just started?']]) {
    const thing = laneWith((_b, i) => (i === 0 ? call('said_earlier') : say(reply)), { tools: { saidEarlier } })
    assert.equal((await thing.lane.converse({ text })).speech, SPEECH.whatToDo, `${text}: ${reply}`)
  }
  // An answer is said whole, a command beside it that ran included.
  for (const text of ['what did I ask you to play last night', 'that game I asked about', 'do you remember what I asked you to set', 'set a timer for five minutes and tell me who won that game I asked about']) {
    const told = laneWith((_b, i) => (i === 0 && text.startsWith('set') ? call('set_timer', { minutes: 5 }) : i < 2 ? call('said_earlier') : say('The Cavs won by six.')), { tools: { saidEarlier } })
    assert.equal((await told.lane.converse({ text })).speech, 'The Cavs won by six.', text)
  }
  // An action dropped beside a look back and a lookup counts as refused.
  const three = laneWith((_b, i) => (i === 0 ? callTools(['said_earlier', {}], ['find_reads', { query: 'x' }], ['set_timer', { minutes: 5 }]) : say("I've started your timer.")), { tools: { saidEarlier } })
  assert.equal((await three.lane.converse({ text: 'what was that and the timer too' })).speech, SPEECH.whatToDo)
  // Refused while the look back hangs until the cap: still a question.
  const slow = laneWith(() => callTools(['said_earlier', {}], ['set_timer', { minutes: 5 }]), { capMs: 60, tools: { saidEarlier: () => new Promise(() => {}) } })
  const capped = await slow.lane.converse({ text: 'do that again' })
  assert.deepEqual([capped.speech, capped.continueConversation], [SPEECH.whatToDo, true])
  // Beside a connector lookup it runs first, and a lookup that fails after it is never handed off.
  const mixed = laneWith((_b, i) => (i === 0 ? callTools(['said_earlier', {}], ['find_reads', { query: 'pull requests' }]) : i === 1 ? call('find_reads', { query: 'pull requests' }) : say('no')), { tools: { saidEarlier } })
  assert.equal((await mixed.lane.converse({ text: 'what was that pull request I asked about, and is it merged' })).speech, "I couldn't finish the lookup.")
  assert.equal(mixed.handoffs.length, 0)
  // A recall question saves nothing.
  const recall = laneWith((_b, i) => (i === 0 ? call('said_earlier') : i === 1 ? call('remember', { text: 'The Cavs won.', kind: 'fact' }) : say('Do you want me to save that the Cavs won?')), { tools: { saidEarlier, saveMemory: async () => assert.fail('saved') } })
  assert.equal((await recall.lane.converse({ text: 'Can you remember that game from last night?' })).speech, 'Do you want me to save that the Cavs won?')
  // Asked whether it remembers, he hears the answer and not just the question after it, whether or not it tried to save.
  for (const first of ['said_earlier', 'remember']) {
    const answer = laneWith((_b, i) => (i === 0 ? callTools(['said_earlier', {}], [first, { text: 'x' }]) : say('The Cavs won by six. Want the box score?')), { tools: { saidEarlier, saveMemory: async () => assert.fail('saved') } })
    assert.equal((await answer.lane.converse({ text: 'Do you remember that game I asked about?' })).speech, 'The Cavs won by six. Want the box score?')
  }
  const unsaved = laneWith((_b, i) => (i === 0 ? callTools(['said_earlier', {}], ['remember', { text: 'x' }]) : say("Got it, I'll remember that.")), { tools: { saidEarlier, saveMemory: async () => assert.fail('saved') } })
  assert.equal((await unsaved.lane.converse({ text: 'remember that game I asked about' })).speech, SPEECH.notSaved)
  // What finished before it looked back is still said.
  const both = laneWith((_b, i) => (i === 0 ? call('set_timer', { minutes: 5 }) : i === 1 ? callTools(['said_earlier', {}], ['play', { what: 'brown_noise' }]) : say('Timer set and playing.')), { tools: { saidEarlier } })
  assert.equal((await both.lane.converse({ text: 'set a timer for five minutes and do that other thing again' })).speech, `Timer set. ${SPEECH.whatToDo}`)
  for (const [text, question] of [['It was seven. Do you mean the 7 a.m. alarm?', 'Do you mean the 7 a.m. alarm?'], ['Do you mean 7 a.m.?', 'Do you mean 7 a.m.?'], ['It is off.', ''], ['Done. Anything else?', ''], ['Alarm set for 7 a.m. Want me to set a backup?', ''], ['Timer set, anything else you need?', ''], ['Timer set, need more?', '']]) assert.equal(lastQuestion(text), question, text)

  // Too much is cut from the oldest, and stays whole JSON for the model.
  const long = laneWith((body, i) => {
    if (i === 0) return call('said_earlier')
    sent = JSON.parse(body.messages.at(-1).content)
    return say('Okay.')
  }, { tools: { saidEarlier: async () => Array.from({ length: 20 }, (_, n) => ({ at: '2026-11-26T09:12:00Z', heard: `${n} ${'x'.repeat(400)}`, said: 'y'.repeat(400) })) } })
  await long.lane.converse({ text: 'what did I say' })
  assert.match(sent.exchanges.at(-1).he_said, /^19 /)
  assert.ok(sent.exchanges.length > 3 && sent.exchanges.length < 20)
})

test('the lane hands a T3 Code thread to the scoped flow and says so; it never starts one itself', async () => {
  const begun = []
  const { lane } = laneWith((_b, n) => (n === 0 ? callTools(['t3_thread', { action: 'start' }]) : say('unused')), {
    tools: { t3Threads: async (input) => { begun.push(input); return { ok: true } } },
  })
  const out = await lane.converse({ text: 'start a thread to fix the login page', satelliteId: 'assist_satellite.voice_pe' })
  assert.equal(out.speech, SPEECH.starting)
  const steered = laneWith((_b, n) => (n === 0 ? callTools(['t3_thread', { action: 'steer', thread: 'habits' }]) : say('unused')), { tools: { t3Threads: async () => ({ ok: true }) } })
  assert.equal((await steered.lane.converse({ text: 'tell habits to use teal' })).speech, SPEECH.scoping)
  assert.equal(begun.length, 1)
  assert.equal(begun[0].action, 'start')
  assert.equal(begun[0].heard, 'start a thread to fix the login page', 'his words, as heard')
  assert.equal(begun[0].satellite, 'assist_satellite.voice_pe')
  assert.equal(begun[0].self, undefined)
  // "Fix yourself": the flow is told it is Totem's own code.
  const own = laneWith((_b, n) => (n === 0 ? callTools(['t3_thread', { action: 'start', self: true }]) : say('unused')), { tools: { t3Threads: async (input) => { begun.push(input); return { ok: true } } } })
  assert.equal((await own.lane.converse({ text: 'fix yourself', satelliteId: 'assist_satellite.voice_pe' })).speech, SPEECH.starting)
  assert.equal(begun.pop().self, true)
  // A refused flow goes back to the model, which says why.
  const refused = laneWith((_b, n) => (n === 0 ? callTools(['t3_thread', { action: 'steer', thread: 'habits' }]) : say('That needs the speaker; start it from Totem.')), {
    tools: { t3Threads: async () => ({ error: 'this needs the speaker to read it back; start it from Totem' }) },
  })
  assert.equal((await refused.lane.converse({ text: 'tell habits to ship' })).speech, 'That needs the speaker; start it from Totem.')
  // The tool takes start and steer only, and nothing else in the lane reaches T3 Code's writes.
  const t3 = VOICE_TOOLS.find((t) => t.function.name === 't3_thread')
  assert.deepEqual((t3.function.parameters.properties as any).action.enum, ['start', 'steer'])
  const merged = laneWith((_b, n) => (n === 0 ? callTools(['t3_thread', { action: 'merge' }]) : say('Merging is not done by voice.')), {
    tools: { t3Threads: async (input) => { begun.push(input); return { ok: true } } },
  })
  assert.equal((await merged.lane.converse({ text: 'merge the habits PR' })).speech, 'Merging is not done by voice.')
  assert.equal(begun.length, 1, 'a merge never reaches the flow')
  assert.ok(VOICE_TOOLS.every((t) => !/merge|deploy|interrupt|launch|send/.test(t.function.name)))
  // The lane's own prompt and the tool agree: a fix that may be merged if small is still started.
  const system = merged.model.requests[0].body.messages[0].content
  assert.match(system, /Merging, deploying, stopping, restarting or deleting a thread, or running a command through T3 Code, is not done by voice/)
  assert.match(system, /when he asks for a fix that may be merged if it stays small, start it with t3_thread anyway/)
  assert.match(t3.function.description, /may be merged if it stays small, start it anyway/)
})

test('the home service names a satellite\'s own parts', async () => {
  const parts = await home.satelliteParts()
  assert.ok(parts.includes('light.voice_pe_led_ring'))
  assert.ok(!parts.includes('assist_satellite.voice_pe'))
  assert.ok(!parts.includes('light.desk_lamp'))
})

test('a voice chat\'s tools: Totem\'s own and reads; nothing that sends, posts, changes another service or starts an agent', () => {
  const ok = (name, builtin, tool = {}, args = {}) => voiceRefusal({ name, builtin, tool: { ...tool, name }, args }) === null
  // Totem's own servers, writes included: that is the point of a hand-off.
  for (const n of ['tasks__create', 'lists__add_items', 'home__call_service', 'gmail__propose_email', 'apple__propose_message', 'search__find', 'chats__list']) assert.ok(ok(n, true), n)
  assert.ok(ok('chats__create', true, {}, { message: 'note' }), 'a chat with no run is only a note')
  // ...less what starts another agent or posts publicly.
  assert.ok(!ok('chats__create', true, {}, { message: 'x', start: 'email Bob' }))
  for (const n of ['totems__ask', 'totems__invite', 'strava__create_activity']) assert.ok(!ok(n, true), n)
  // Any other server: reads (annotation, else a read verb) and propose_* only.
  assert.ok(ok('github__list_issues', false))
  assert.ok(ok('t3code__t3_thread_list', false, { annotations: { readOnlyHint: true } }))
  assert.ok(!ok('t3code__t3_thread_list', false), 'a name it cannot read as a read, with no annotation: refused')
  assert.ok(!ok('resend__send-email', false, { annotations: { readOnlyHint: true } }), 'a readOnlyHint does not clear a name that says it sends')
  assert.ok(ok('t3code__t3_thread_read', false, { annotations: { readOnlyHint: true } }), 'a readOnlyHint clears a name that says nothing either way')
  for (const n of ['resend__send-email', 'github__create_or_update_file', 'github__merge_pull_request', 'github__issue_write', 't3code__t3_thread_launch', 't3code__t3_thread_send', 't3code__t3_thread_interrupt', 't3code__pull_request_merge', 't3code__t3_workflow', 't3code__delegate_task', 't3code__schedule_task', 'ncentral__run_agent_script', 'neon__run_sql', 'microsoft_365__outlook_create_event', 'thread__add_ticket_note']) {
    assert.ok(!ok(n, false), n)
  }
  assert.ok(!ok('github__get_file_contents', false, { annotations: { readOnlyHint: false } }), 'a tool that says it writes, whatever its name')
  assert.ok(!ok('mail__propose_send', false), 'only Totem\'s own propose_* tools stage; another server\'s may do anything')
  assert.match(voiceRefusal({ name: 'resend__send-email', builtin: false, tool: { name: 'resend__send-email' } }), /propose_email/)
})

test('alarm questions use the local schedule without a model, with the HA clock and live snoozes', async () => {
  const snapshot: any = {
    sync: { ok: true }, timeZone: { ha: 'America/New_York', totem: 'UTC' },
    alarms: [
      { enabled: true, nextAt: '2026-11-27T12:30:00Z' },
      { enabled: false, nextAt: '2026-11-26T12:45:00Z' },
      { enabled: true, nextAt: '2026-11-26T12:55:00Z' },
      { enabled: false, ring: { state: 'snoozed' } },
    ],
  }
  const { lane, model, handoffs } = laneWith(() => 'hang', { tools: { alarms: { list: () => snapshot } } })
  for (const text of ['Do I have any alarms on right now?', 'what alarms do I have active right now', 'What alarms do I have?', 'list my alarms',
    'Have I set any alarms?', 'What are my active alarms?', 'Are any alarms set?', 'What alarms are currently active?']) {
    const reply = await lane.converse({ text })
    assert.equal(reply.speech, 'One alarm is snoozed. You have 2 alarms set for 7:55 AM today and 7:30 AM tomorrow.')
  }
  assert.match((await lane.converse({ text: 'When is my next alarm?' })).speech, /7:55 AM today\.$/)
  snapshot.alarms = [{ enabled: true, date: '2027-02-11', nextAt: null }]
  assert.match((await lane.converse({ text: 'my alarms' })).speech, /1 enabled alarm/)
  snapshot.alarms = []
  assert.equal((await lane.converse({ text: 'my alarms' })).speech, 'You have no alarms set.')
  snapshot.sync.ok = false
  assert.match((await lane.converse({ text: 'my alarms' })).speech, /couldn't confirm/)
  assert.deepEqual(model.requests, [])
  assert.deepEqual(handoffs, [])
  const mixed = laneWith(() => say('Which one?'))
  await mixed.lane.converse({ text: 'List my alarms and cancel the last one.' })
  assert.equal(mixed.model.requests.length, 1)
})

test('two alarms and lights get one confirmation, with no second model narration', async () => {
  const alarms = { setVoice: async () => ({ synced: true, timeZone: 'UTC', alarms: ['07:00', '07:30'].map((time) => ({ time, date: '2026-11-27' })) }) }
  for (const id of ['light.bedroom_lamp', 'light.missing']) {
    const { lane, model } = laneWith(() => callTools(['home_control', { domain: 'light', service: 'turn_off', entity_id: [id] }],
      ['set_alarm', { alarms: [{ time: '07:00' }, { time: '07:30' }] }]), { tools: { alarms } })
    const { speech } = await lane.converse({ text: 'Turn off the lights and set alarms for seven and seven thirty.' })
    assert.equal(speech, 'Alarms set for 7:00 AM tomorrow and 7:30 AM tomorrow. ' + (id.endsWith('missing') ? "I couldn't confirm all the device changes." : 'Lights off.'))
    assert.equal(model.requests.length, 1)
  }
})

test('a goodnight story is spoken directly and a slow one goes to the chat intact', async () => {
  const text = 'Can you say a goodnight story?'
  const { lane, model } = laneWith(() => say('A fox closed her book. The moon went to sleep.'))
  assert.match((await lane.converse({ text })).speech, /moon went to sleep/)
  assert.equal(model.requests[0].body.tools, undefined)
  const slow = laneWith(() => 'hang', { capMs: 160 })
  assert.equal((await slow.lane.converse({ text })).speech, 'On it.')
  assert.equal(slow.handoffs[0].heard, text)
  const topic = 'Tell me a bedtime story about a fox.'
  await slow.lane.converse({ text: topic })
  assert.equal(slow.handoffs[1].heard, topic)
  const parts = []
  const speaker = createSpeakBack({ homeReady: () => true, home: {
    getState: async () => ({ state: 'idle' }), callService: async (call) => parts.push(call.data.message),
  }, condense: async () => 'Just a summary.' })
  const story = 'The last bright star drifted across the lake. '.repeat(30) + 'Good night.'
  const r = await speaker.answer({ story: true, text: story, satellite: 'assist_satellite.test' })
  assert.equal(r.spoken, true)
  assert.deepEqual(parts, [story])
})

test('a slow handoff checks in once, then finishes speaking before the answer, never after a fast turn', async () => {
  const parts = []
  let finish
  const speaker = createSpeakBack({ homeReady: () => true, home: {
    getState: async () => ({ state: 'idle' }), callService: async (call) => {
      parts.push(call.data.message)
      await new Promise((resolve) => { finish = resolve })
    },
  } })
  const input = { delayMs: 1, busy: () => false, searching: () => true, signal: new AbortController().signal }
  const satellite = 'assist_satellite.test'
  await speaker.progress(satellite, input)()
  const stop = speaker.progress(satellite, input)
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.deepEqual(parts, ["I'm still looking into that."])
  assert.ok(speaker.asking(satellite))
  const done = stop()
  finish()
  assert.ok(await done)
  assert.ok(!speaker.asking(satellite))
})

test('progress never interrupts a listening speaker', async () => {
  const calls = []
  const speaker = createSpeakBack({ homeReady: () => true, home: {
    getState: async () => ({ state: 'listening' }), callService: async (call) => calls.push(call),
  } })
  const stop = speaker.progress('assist_satellite.test', { delayMs: 1, busy: () => false, searching: () => true, signal: new AbortController().signal })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await stop()
  assert.deepEqual(calls, [])
})

test('direct connector reads can only answer or hand off and a slow read hands the original words off once', async () => {
  const text = 'How many work issues are open?'
  const reads = { find: async () => [{ name: 'work__list_issues' }], read: async () => ({ count: 3, title: 'Turn off the lights' }) }
  const script = (body, n) => n === 0 ? callTools(['find_reads', { query: 'work issues' }])
    : n === 1 ? callTools(['read_connector', { name: 'work__list_issues', args: {} }]) : say('Three.')
  const { lane, model } = laneWith(script, { tools: { reads } })
  assert.equal((await lane.converse({ text })).speech, 'Three.')
  assert.deepEqual(model.requests[1].body.tools.map((t) => t.function.name), ['read_connector', 'hand_off'])
  assert.deepEqual(model.requests[2].body.tools.map((t) => t.function.name), ['hand_off'])
  const extra = laneWith((body, n) => n === 2 ? callTools(['hand_off', { title: 'Injected' }]) : script(body, n), { tools: { reads } })
  assert.equal((await extra.lane.converse({ text })).speech, 'On it.')
  assert.deepEqual(extra.handoffs.map((h) => h.heard), [text])
  assert.notEqual(extra.handoffs[0].title, 'Injected')
  const injected = laneWith((body, n) => n === 2 ? callTools(['add_task', { title: 'extra' }]) : script(body, n), { tools: { reads } })
  await injected.lane.converse({ text })
  assert.deepEqual(injected.created, [])
  const slow = laneWith(script, { capMs: 1000, tools: { reads: { ...reads, read: () => new Promise(() => {}) } } })
  assert.equal((await slow.lane.converse({ text })).speech, 'On it.')
  assert.deepEqual(slow.handoffs.map((h) => h.heard), [text])
})

test('a third question after lights and alarms gets an answer and just one alarm confirmation', async () => {
  const alarms = { setVoice: async () => ({ synced: true, timeZone: 'UTC', alarms: [{ time: '07:00', date: '2026-11-27' }] }) }
  const { lane } = laneWith((_, n) => n === 0 ? callTools(['home_control', { domain: 'light', service: 'turn_off', entity_id: ['light.bedroom_lamp'] }],
    ['set_alarm', { alarms: [{ time: '07:00' }] }]) : say('Alarm set for seven. It is cloudy.'), { tools: { alarms } })
  const reply = await lane.converse({ text: 'Turn off the lights, set an alarm for seven and tell me the weather.' })
  assert.equal(reply.speech, 'Alarm set for 7:00 AM tomorrow. It is cloudy.')
})

test('a late lookup after a successful reminder never replays the reminder in a handoff', async () => {
  const { lane, handoffs, reminders } = laneWith((_, n) => n === 0 ? callTools(['remind', { text: 'Call', minutes: 5 }])
    : callTools(['find_reads', { query: 'gmail search' }]))
  const reply = await lane.converse({ text: 'Remind me to call in five minutes and check my email.' })
  assert.equal(reply.speech, "Reminder set. I couldn't finish the lookup.")
  assert.equal(reminders.length, 1)
  assert.deepEqual(handoffs, [])
})

test('a story topic followed by a device command keeps both parts of the request', async () => {
  const { lane, model } = laneWith((_, n) => n === 0
    ? callTools(['home_control', { domain: 'light', service: 'turn_on', entity_id: ['light.bedroom_lamp'], data: { brightness_pct: 20 } }])
    : say('A fox curled up under the moon.'))
  const reply = await lane.converse({ text: 'Tell me a bedtime story about a fox and dim the lights.' })
  assert.ok(model.requests[0].body.tools?.some((t) => t.function.name === 'home_control'))
  assert.equal(reply.speech, 'A fox curled up under the moon.')
})

test('a yes or no question after setting an alarm still gets an answer', async () => {
  const alarms = { setVoice: async () => ({ synced: true, timeZone: 'UTC', alarms: [{ time: '07:00', date: '2026-11-27' }] }) }
  const { lane } = laneWith((_, n) => n === 0 ? callTools(['set_alarm', { alarms: [{ time: '07:00' }] }])
    : say('Rain is likely.'), { tools: { alarms } })
  const reply = await lane.converse({ text: 'Set an alarm for seven and is it going to rain?' })
  assert.equal(reply.speech, 'Alarm set for 7:00 AM tomorrow. Rain is likely.')
})

test('escaping a dense connector result never cuts off a response marked complete', async () => {
  const rows = Array.from({ length: 185 }, () => ({ a: 'x', b: 1 }))
  const { lane, model } = laneWith((_, n) => n === 0 ? callTools(['read_connector', { name: 'work__list_rows' }])
    : say('185 rows.'), { tools: { reads: { read: async () => rows } } })
  await lane.converse({ text: 'How many rows?' })
  const result = JSON.parse(model.requests[1].body.messages.at(-1).content)
  assert.equal(result.partial, false)
  assert.deepEqual(JSON.parse(result.data), rows)
})

// ---- alarms: stop, cancel and a duration, said whole --------------------------------------

test('whole alarm commands are read from his words, and anything more goes to the model', () => {
  for (const [text, minutes] of [
    ['Set an alarm for 30 minutes from now.', 30], ['Totem, set an alarm for thirty minutes from now', 30], ['set an alarm 30 minutes from now', 30],
    ['Can you please set an alarm in 45 minutes?', 45], ['Set alarm for one minute.', 1], ['set a 30-minute alarm', 30], ['Set an alarm for an hour.', 60],
    ['wake me up in half an hour', 30], ['Wake me in an hour and a half', 90], ['set an alarm for 1 hour and 15 minutes from now', 75],
    ['set an alarm for two and a half hours from now', 150], ['Set me an alarm for twenty-five minutes, please', 25], ['alarm in 5 minutes', 5], ['set an alarm for 1.5 hours from now', 90], ['wake me in a couple of hours', 120], ['I need an alarm in about 30 minutes', 30],
  ] as const) assert.deepEqual(alarmCommand(text), { kind: 'set', minutes }, text)
  for (const text of ['Cancel all alarms.', 'cancel all my alarms', 'Totem cancel all of my alarms', 'delete every alarm', 'Cancel my alarms', 'clear the alarms',
    'turn off all alarms please', 'cancel alarms', 'cancel each alarm', 'cancel all my scheduled alarms']) assert.deepEqual(alarmCommand(text), { kind: 'cancel' }, text)
  for (const text of ['Totem stop', 'Stop.', 'Totem, stop!', 'stop totem', 'stop stop stop', 'Hey Totem, turn it off', 'shut up', 'Stop the music', 'turn that off']) {
    assert.deepEqual(alarmCommand(text), { kind: 'stop', named: false, all: false, elseCancel: false }, text)
  }
  for (const text of ['Totem stop the alarm', 'stop my alarm', 'turn the alarm off', 'cancel the alarm', 'alarm off']) {
    assert.deepEqual(alarmCommand(text), { kind: 'stop', named: true, all: false, elseCancel: false }, text)
  }
  for (const text of ['stop all alarms', 'turn off the alarms', 'turn my alarms off']) {
    assert.deepEqual(alarmCommand(text), { kind: 'stop', named: true, all: true, elseCancel: true }, text)
  }
  for (const text of ['set an alarm for 30', 'set an alarm for 7:30', 'set an alarm for 30 minutes before my meeting', 'set an alarm for 15 minutes past six', 'set an alarm for 2000 minutes',
    'cancel all alarms except seven', 'cancel all alarms tomorrow', 'cancel all timers', "don't cancel all alarms", 'cancel my seven am alarm', 'stop the brown noise', 'stop the timer',
    'stop my habits thread', 'should I cancel all alarms', 'cancel my other alarm', '', 'set a timer for 30 minutes']) assert.equal(alarmCommand(text), null, text)
  // The ones just spoken of: a stop while one rings, else for the model, never every alarm.
  for (const text of ['cancel both alarms', 'cancel those alarms', 'cancel all of those alarms', 'turn off both of those alarms']) assert.equal((alarmCommand(text) as any)?.elseCancel, false, text)
  assert.deepEqual(alarmCommand('wake me in .5 hours'), { kind: 'set', minutes: 30 })
  assert.equal(minutesFromNow('I want an alarm in 30 minutes for the laundry'), 30)
  assert.equal(minutesFromNow('Wake me up in like three minutes'), 3)
  assert.equal(minutesFromNow('Turn off the lights, set alarm for 30 minutes'), 30)
  for (const text of ['set an alarm for 7 pm, 30 minutes from now', 'alarms in 10 minutes and in 20 minutes', 'an alarm in 30 minutes before the game', 'set an alarm for 7',
    'My flight is in 3 hours, wake me up at five', "Set an alarm for seven, I'm going to bed in 30 minutes", 'set an alarm for seven and turn off the lights in 10 minutes',
    'Set an alarm for 1 hour 30 minutes before noon', 'Set an alarm for 1 hour and 30 minutes before my 5 pm meeting', 'Wake me up in 1 hour and a half before my flight', 'Set an alarm for 1 hour and a quarter after dinner', 'Wake me up an hour earlier tomorrow', 'Set my alarm 30 minutes earlier tomorrow', 'set an alarm for one hour thirty from now', 'cancel my alarm in 30 minutes and set one for 8 am']) assert.equal(minutesFromNow(text), null, text)
  for (const text of ['Turn off the lights. What time is my alarm?', 'turn off the lamp when my alarm goes off', 'turn off the lights and set an alarm',
    'Did I cancel my alarm?', 'Remind me to turn off my alarm at 8', "Don't cancel my alarm", 'Remind me to eat and turn off my alarm']) assert.equal(asksToCancel(text), false, text)
  for (const text of ['Get rid of all my alarms and set one for 8', 'Cancel my 7 and 8 alarms and remind me at 9', 'What time is it, and cancel my alarms', 'cancel my work alarm', 'cancel my 7a.m. alarm', 'cancel my 7 am alarm', "cancel tomorrow's 8 o'clock alarm", 'turn my 7:30 alarm off']) assert.equal(asksToCancel(text), true, text)
})

test('a repeated word never holds up the lane', () => {
  // Each more "one" used to double the time: 36 of them took minutes, all of it on the bridge's one thread.
  const from = process.cpuUsage()
  for (const verb of ['cancel', 'erase']) asksToCancel(`${verb} ${'one '.repeat(24)}more`)
  const { user } = process.cpuUsage(from)
  assert.ok(user < 200_000, `${user} µs`)
})

const QUIET_ROOM = { active: false, sounding: [], snoozed: [], ended: [], backup: false, unknown: false, unsure: false }
const goingOff = (over = {}) => {
  const calls = []
  const alarms = {
    calls,
    ringing: async () => ({ ...QUIET_ROOM, active: true, sounding: ['wake'] }),
    stopRinging: async (opts) => { calls.push(['stop', opts]); return { ok: true, stopped: ['wake'], unconfirmed: [] } },
    cancel: async (ids) => {
      calls.push(['cancel', ids])
      return { none: false, synced: true, deleted: [{ time: '03:39', date: '2026-11-27' }], off: [], stopped: [], unconfirmed: [], timeZone: 'UTC' }
    },
    setVoice: async (items) => { calls.push(['set', items]); return { synced: true, timeZone: 'UTC', alarms: [{ time: '12:30', date: '2026-11-26' }] } },
    list: () => ({ alarms: [{ id: 'a', enabled: true, time: '03:39', date: '2026-11-27' }, { id: 'b', enabled: true, time: '19:00', days: ['mon'] }] }),
    ...over,
  }
  return alarms
}

test('"Totem stop" while an alarm rings ends the alarm, never the brown noise, even with the model down', async () => {
  fake.setState(LOOP_PLAYER, 'playing', {})
  for (const text of ['Totem stop', 'Stop the noise', 'Turn it off', 'stop the alarm']) {
    const alarms = goingOff()
    const before = fake.calls.length
    const { lane, model } = laneWith(() => 'hang', { tools: { alarms } })
    // A question waiting for his answer does not swallow it, and still waits afterwards.
    lane.expectFollowUp({ satellite: 'assist_satellite.voice_pe', threadId: 'chat-9' })
    assert.equal((await lane.converse({ text, satelliteId: 'assist_satellite.voice_pe' })).speech, 'Alarm off.', text)
    assert.deepEqual(alarms.calls, [['stop', { snoozed: false }]])
    assert.equal(fake.calls.length, before, 'nothing under the alarm was touched')
    assert.equal(model.requests.length, 0)
    assert.equal(lane.heldByOther({ satellite: 'assist_satellite.voice_pe', threadId: 'another' }), true)
  }
})

test('an alarm Home Assistant has not confirmed stopped is never called off', async () => {
  for (const stopRinging of [async () => ({ ok: false, unconfirmed: ['wake'] }), () => new Promise(() => {}), async () => { throw new Error('no') }]) {
    const { lane } = laneWith(() => 'hang', { tools: { alarms: goingOff({ stopRinging }), alarmWaitMs: 30 } })
    assert.equal((await lane.converse({ text: 'Totem stop' })).speech, "I'm still trying to stop the alarm.")
  }
})

test('with nothing ringing "stop" is as before; "stop the alarm" ends a snooze; "stop all alarms" cancels them', async () => {
  const quiet = goingOff({ ringing: async () => QUIET_ROOM })
  const plain = laneWith(() => say('Stopped what?'), { tools: { alarms: quiet } })
  await plain.lane.converse({ text: 'Totem stop' })
  assert.equal(plain.model.requests.length, 1)
  assert.deepEqual(quiet.calls, [])
  await plain.lane.converse({ text: 'stop all alarms' })
  assert.deepEqual(quiet.calls, [['cancel', null]])
  const asleep = goingOff({ ringing: async () => ({ ...QUIET_ROOM, snoozed: ['wake'] }) })
  const snoozed = laneWith(() => say('Okay?'), { tools: { alarms: asleep } })
  await snoozed.lane.converse({ text: 'Totem stop' })
  assert.deepEqual(asleep.calls, [], 'a bare stop is for what is sounding')
  assert.equal((await snoozed.lane.converse({ text: 'stop my alarm' })).speech, 'Alarm off.')
  assert.deepEqual(asleep.calls, [['stop', { snoozed: true }]])
})

test('a model that stops the music while an alarm rings stops the alarm; a named sleep sound is still the sound', async () => {
  const calls = [['play', { what: 'stop' }], ['home_control', { domain: 'script', service: 'turn_on', entity_id: ['script.totem_brown_noise_off'] }],
    ['home_control', { domain: 'media_player', service: 'media_stop', entity_id: ['media_player.voice_pe'] }]]
  for (const call of calls) {
    const alarms = goingOff()
    const before = fake.calls.length
    const { lane } = laneWith(() => callTools(call), { tools: { alarms, musicPlayer: () => 'media_player.voice_pe' } })
    assert.equal((await lane.converse({ text: 'Make that thing stop already' })).speech, 'Alarm off.', call[0] as string)
    assert.equal(alarms.calls.length, 1)
    assert.equal(fake.calls.length, before)
  }
  const both = laneWith(() => callTools(calls[0], ['home_control', { domain: 'light', service: 'turn_off', entity_id: ['light.bedroom_lamp'] }]), { tools: { alarms: goingOff() } })
  assert.equal((await both.lane.converse({ text: 'Stop the music and turn off the lights' })).speech, 'Alarm off. Lights off.')
  // A plain stop of the alarm is one whatever sound is named beside it, and both stop when he says both.
  for (const [text, sounds] of [['Stop the alarm and tell me if it will rain', 0], ['Stop the alarm but keep the brown noise on', 0], ['Stop the alarm and the brown noise', 1]] as const) {
    const alarms = goingOff()
    const before = fake.calls.length
    await laneWith(() => callTools(['play', { what: 'stop' }]), { tools: { alarms } }).lane.converse({ text })
    assert.deepEqual([alarms.calls.map((c) => c[0]), fake.calls.slice(before).filter((c) => JSON.stringify(c.data).includes('brown_noise_off')).length], [['stop'], sounds], text)
  }
  // Asking for sleep is not naming a sleep sound.
  const tired = goingOff()
  await laneWith(() => callTools(['play', { what: 'stop' }]), { tools: { alarms: tired } }).lane.converse({ text: 'Make it quit already, let me sleep' })
  assert.equal(tired.calls.length, 1)
  const alarms = goingOff()
  const { lane } = laneWith(() => 'hang', { tools: { alarms } })
  const before = fake.calls.length
  fake.setState(LOOP_PLAYER, 'idle', {})
  await lane.converse({ text: 'stop the brown noise' })
  assert.deepEqual(fake.calls.slice(before).map((c) => c.data.entity_id), ['script.totem_brown_noise_off'])
  assert.deepEqual(alarms.calls, [])
})

test('"cancel all alarms" and a duration run without the model', async () => {
  const alarms = goingOff({ ringing: async () => QUIET_ROOM })
  const { lane, model } = laneWith(() => 'hang', { tools: { alarms } })
  assert.equal((await lane.converse({ text: 'Cancel all alarms.' })).speech, 'Canceled your 3:39 AM alarm tomorrow.')
  assert.equal((await lane.converse({ text: 'Set an alarm for 30 minutes from now.' })).speech, 'Alarm set for 12:30 PM today.')
  assert.deepEqual(alarms.calls, [['cancel', null], ['set', [{ minutes: 30 }]]])
  assert.equal(model.requests.length, 0)
  for (const cancel of [() => new Promise(() => {}), async () => { throw new Error('disk') }]) {
    const bad = laneWith(() => 'hang', { tools: { alarms: goingOff({ cancel }), alarmWaitMs: 30 } })
    assert.doesNotMatch((await bad.lane.converse({ text: 'Cancel all alarms.' })).speech, /^Canceled/)
  }
})

test('what a cancel says: how many, what repeats, and never "canceled" for sure while one may still ring', () => {
  const now = Date.parse('2026-11-26T12:00:00Z')
  const base = { none: false, synced: true, deleted: [], off: [], stopped: [], unconfirmed: [], timeZone: 'UTC' }
  const one = { time: '07:00', date: '2026-11-26' }
  const daily = { time: '06:30', days: ['mon'] }
  assert.equal(speakCanceled({ ...base, none: true }, now), 'You have no alarms set.')
  assert.match(speakCanceled({ ...base, none: true, synced: false }, now), /may still ring/)
  assert.doesNotMatch(speakCanceled({ ...base, synced: false, off: [daily] }, now), /stays off/)
  assert.equal(speakCanceled({ ...base, off: [daily] }, now), 'Canceled your 6:30 AM alarm. It repeats, so it stays off until you turn it back on.')
  assert.equal(speakCanceled({ ...base, deleted: [one, one], off: [daily] }, now), 'Canceled 3 alarms. The repeating one stays off until you turn it back on.')
  assert.equal(speakCanceled({ ...base, stopped: ['x'] }, now), 'Alarm off.')
  assert.match(speakCanceled({ ...base, synced: false, deleted: [one] }, now), /hasn't confirmed it, so it may still ring/)
  assert.match(speakCanceled({ ...base, deleted: [one], unconfirmed: ['x'] }, now), /couldn't confirm that the alarm going off has stopped/)
})

test('which alarms a cancel means comes from his words alone, and a word Totem does not know cancels nothing', () => {
  const once = { id: 'once', time: '03:39', date: '2026-11-27' }
  const mon = { id: 'mon', time: '19:00', days: ['mon'] }
  const work = { id: 'work', time: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }
  const sat = { id: 'sat', time: '07:00', date: '2026-11-28' }
  const read = (text, on, question = '') => {
    const plan: any = resolveCancel(cancelRequest(text, question), on, '2026-11-26') // a Thursday
    return plan.say ? 'ask' : plan.oneDay ? 'one day' : plan.ids ? plan.ids.join() : 'all'
  }
  const two = [once, mon]
  for (const [text, meant] of [
    ['Cancel all my alarms', 'all'], ['Cancel both of my alarms', 'ask'], ['Cancel all three alarms', 'ask'], ['Cancel all two alarms', 'all'],
    ['Cancel my 3:39 alarm', 'once'], ['Cancel the 3:39 a.m. alarm, please', 'once'], ['cancel my three thirty nine alarm', 'once'], ["Cancel tomorrow's alarm", 'once'],
    ["Cancel my alarm for tomorrow morning", 'once'], ["Cancel Sunday's 3:39 alarm", 'ask'], ['Cancel my 7 pm alarms', 'mon'], ["Cancel my seven o'clock alarm", 'mon'],
    ['Cancel my 7 am alarm', 'ask'], ['Cancel my 7a.m. alarm', 'ask'], ['Cancel my Monday 7 pm alarm', 'mon'], ['Cancel my Tuesday 7 pm alarm', 'ask'],
    ['Turn my 7 pm alarm off', 'mon'], ['I need you to cancel the 3:39 alarm', 'once'], ['Cancel the 3:39 and 7 pm alarms', 'ask'], ['Cancel tonight\'s alarm', 'once'],
    ['Cancel all my alarms except the 7 pm one', 'once'], ['Cancel all my alarms, except for 9', 'ask'], ['Cancel all my alarms but the work one', 'ask'],
    ['Cancel all my alarms for next week', 'ask'], ['Cancel all my alarms for work', 'ask'], ['Cancel my work alarms', 'ask'], ['Cancel my nine alarm', 'ask'],
    ['Cancel my alarm', 'ask'], ['Turn off the alarm', 'ask'], ['Look at my alarms and cancel the early one', 'ask'], ["Don't cancel all my alarms", 'ask'],
    ['Cancel my 7 pm alarm just for next Monday', 'ask'], ['Cancel my 7 pm alarm just once', 'one day'], ['Cancel all my alarms. Not the 7 pm though', 'ask'],
    ['Cancel all my alarms and keep the 7 pm one', 'ask'], ['Turn off the lights and cancel all my alarms', 'ask'], ['Cancel my two alarms', 'all'], ['Cancel my three alarms', 'ask'], ['Cancel my two morning alarms', 'ask'], ['Cancel both my two evening alarms', 'ask'],
    ['Cancel my 3:39 alarm and turn off the lights', 'ask'], ['Cancel my appointment at 7 pm', 'ask'],
  ]) assert.equal(read(text, two), meant, text)
  for (const [text, on, meant] of [
    ['Cancel my alarm', [mon], 'mon'], ['Turn off the alarm', [mon], 'ask'], ['Cancel my 9 am alarm', [work], 'ask'], ['Cancel my 7 am alarm', [work], 'work'],
    ["Cancel tomorrow's 7 am alarm", [work], 'one day'], ['Cancel my Friday alarm', [work], 'one day'], ['Cancel my 7 am alarm', [work, sat], 'ask'],
    ["Cancel Saturday's 7 am alarm", [work, sat], 'sat'], ['Cancel the repeating 7 am alarm', [work, sat], 'work'], ['Cancel my seven alarm', [mon, sat], 'ask'],
    ['Cancel my 7 am alarms', [work, sat, mon], 'work,sat'], ['Cancel my 3:39 and 7 pm alarms', [mon], 'ask'], ['Cancel my 7 am and 7 pm alarms', [work, mon], 'ask'], ['Cancel my two alarms', [work, { id: 'two', time: '14:00', date: '2026-11-27' }], 'all'],
    ['Cancel my alarms for tomorrow and Sunday', [once], 'ask'], ['Cancel my alarm', [], 'all'],
  ] as [string, any[], string][]) assert.equal(read(text, on), meant, text)
  // With anything else beside it, a new alarm or a second one, a cancel is not guessed at.
  const at = (id, time, date) => ({ id, time, date })
  const seven = at('seven', '07:00', '2026-11-27')
  const eight = at('eight', '08:00', '2026-11-27')
  for (const [text, on, meant] of [
    ['Cancel my alarm and set one for 8', [seven], 'ask'], ['Cancel my alarm. Set an alarm for 8 AM.', [seven, eight], 'ask'], ['Cancel my 7 AM alarm and set one for 8', [seven, eight], 'ask'],
    ['Cancel all my alarms and set one for 7', [seven, eight], 'ask'], ['Cancel my alarm set one for 8', [seven, eight], 'ask'], ['Cancel my alarm, set for 8', [seven, eight], 'ask'],
    ['Cancel all my set alarms', [seven, eight], 'all'], ['Cancel the alarm I have set for 8', [seven, eight], 'eight'], ['Cancel all the alarms I have set', [seven, eight], 'all'],
    ['Cancel one of my alarms', [seven, eight], 'ask'], ['Cancel two of my alarms', [seven, at('two', '02:00', '2026-11-27')], 'ask'], ['Cancel every one of my alarms', [seven, eight], 'all'],
    ['Cancel my alarms at one', [seven, eight], 'ask'], ['Cancel my alarm at one', [seven], 'ask'], ['Cancel my alarm at one', [seven, at('one', '13:00', '2026-11-27')], 'one'],
    ["Cancel tomorrow's alarm", [work, eight], 'ask'], ['Cancel my alarm, and turn off the lights', [seven], 'ask'], ['Cancel my 7 and 8 alarms', [seven, eight, at('late', '20:00', '2026-11-27')], 'ask'],
    ['Cancel my 7 and 8 alarms', [seven, eight], 'ask'], ["Cancel tomorrow's 7 and 8 alarms", [seven, eight], 'ask'], ['Cancel my 7 AM alarm tomorrow and Saturday', [seven, at('x', '09:00', '2026-11-28')], 'ask'], ['Cancel all 2 alarms in the morning', [seven, eight, at('x', '09:00', '2026-11-27')], 'ask'], ['Cancel my 7, 8 and 9 alarms', [seven, eight], 'ask'],
    ["Cancel tomorrow's 7 am alarm and Saturday's 8 am alarm", [eight, at('x', '07:00', '2026-11-28')], 'ask'], ["Cancel tomorrow's 7 am alarm and Saturday's 8 am alarm", [seven, at('x', '08:00', '2026-11-28')], 'ask'],
    ['Cancel my two morning alarms', [seven, eight], 'seven,eight'], ['Cancel my two morning alarms', [at('two', '02:00', '2026-11-27')], 'ask'], ['Cancel all three morning alarms', [seven, eight], 'ask'],
    ['Cancel my 8 am alarm', [], ''], ['Cancel my alarm and keep the 8 one', [seven, eight], 'ask'],
  ] as [string, any[], string][]) assert.equal(read(text, on), meant, text)
  // An answer means what was asked, no more.
  for (const [asked, text, meant] of [
    ['Cancel all of your alarms?', 'Yes', 'all'], ['You have two alarms. Do you want me to cancel all your alarms?', 'yeah do it', 'all'], ['Cancel the 3:39 one?', 'Yes please', 'once'],
    ['Cancel all of your alarms except the 7 PM one?', 'Yes', 'once'], ['Those are all your alarms. Cancel the early one?', 'Yes', 'ask'], ['Cancel all your work alarms?', 'Yes', 'ask'],
    ['Which alarm should I cancel?', 'the 7 pm one', 'mon'], ['Which alarm should I cancel?', 'All of them.', 'all'], ['Which alarm should I cancel?', 'Yes', 'ask'],
    ['Cancel the 3:39 one?', 'No, cancel the 7 pm one', 'mon'], ['Which alarm should I cancel?', 'No alarms', 'ask'], ['Which alarm should I cancel?', 'No, all of them', 'all'],
    ['Which alarm should I cancel?', 'Just one of them', 'ask'], ['Which alarm should I cancel?', 'Set an alarm for 7 pm', 'ask'], ['What time should the alarm be?', '7 pm', 'ask'],
  ]) assert.equal(read(text, two, asked), meant, `${asked} ${text}`)
})

test('a cancel is carried out from his words, without the model when it is all he asked, and only its result is spoken', async () => {
  const quiet = (over = {}) => goingOff({ ringing: async () => QUIET_ROOM, ...over })
  const alone = quiet()
  const plain = laneWith(() => 'hang', { tools: { alarms: alone } })
  await plain.lane.converse({ text: 'Cancel my 3:39 alarm' })
  assert.deepEqual([alone.calls, plain.model.requests.length], [[['cancel', ['a']]], 0])
  // Asked which, his answer finishes it.
  const which = await plain.lane.converse({ text: 'Cancel my alarm', conversationId: 'c' })
  assert.match(which.speech, /one at 3:39 AM tomorrow and a repeating 7:00 PM alarm\. Which alarm should I cancel\?$/)
  assert.equal(which.continueConversation, true)
  await plain.lane.converse({ text: 'The 7 pm one', conversationId: 'c' })
  assert.deepEqual([alone.calls.at(-1), plain.model.requests.length], [['cancel', ['b']], 0])
  // A question about something else is not one about alarms.
  const meeting = quiet()
  const other = laneWith(() => say('Cancel the 7 PM one?'), { tools: { alarms: meeting } })
  await other.lane.converse({ text: 'Move my dinner', conversationId: 'c' })
  await other.lane.converse({ text: 'Yes', conversationId: 'c' })
  assert.deepEqual(meeting.calls, [])
  const mixed = quiet()
  const both = laneWith(() => callTools(['home_control', { domain: 'light', service: 'turn_off', entity_id: ['light.bedroom_lamp'] }], ['cancel_alarms', { which: 'scheduled' }]), { tools: { alarms: mixed } })
  const unclear = await both.lane.converse({ text: 'Turn off the lights and cancel my work alarm' })
  assert.equal(unclear.speech, 'Lights off. Which alarm should I cancel: the time of one, or all of them?')
  assert.deepEqual(mixed.calls, [])
  // Leaving it, or moving on, is answered as usual; a claim is not.
  for (const [text, said, spoken] of [['Never mind', 'Okay, no problem.', /no problem/], ['Never mind, leave them on', "Okay, I'll leave them on.", /leave them on/],
    ['What is the capital of France?', 'Sure. It is Paris.', /Paris/], ['The early one', "Okay, it's off.", /^Which alarm/], ['The early one', 'Done.', /^Which alarm/], ['The early one', "I've turned it off.", /^Which alarm/]] as const) {
    const { lane } = laneWith(() => say(said), { tools: { alarms: quiet() } })
    await lane.converse({ text: 'Cancel my alarm', conversationId: 'c' })
    assert.match((await lane.converse({ text, conversationId: 'c' })).speech, spoken, text)
  }
  // The model's own words about it are never said, whether it called the tool or not.
  for (const said of ['Done, it\'s off.', "Your alarm won't go off.", "It's already off.", 'Sorted.']) {
    for (const text of ['Turn my work alarm off', 'Cancel my wake-up alarm']) {
      for (const call of [true, false]) {
        const alarms = quiet()
        const { lane } = laneWith((_, n) => (!n && call ? callTools(['cancel_alarms', { which: 'scheduled' }]) : say(said)), { tools: { alarms } })
        assert.match((await lane.converse({ text })).speech, /^Which alarm should I cancel/, `${text}: ${said}`)
        assert.deepEqual(alarms.calls, [])
      }
    }
  }
})

test('"stop the 7 AM alarm" ends that ring and leaves its schedule on; "cancel" and another day do not', async () => {
  const ringing = async () => ({ ...QUIET_ROOM, active: true, sounding: ['daily'] })
  const list = () => ({ alarms: [{ id: 'daily', enabled: true, time: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }, { id: 'late', enabled: true, time: '19:00', days: ['mon'] }] })
  const now = () => Date.parse('2026-11-26T07:00:30Z')
  for (const [text, calls] of [
    ['Stop the 7 AM alarm', [['stop', { snoozed: true, ids: ['daily'] }]]], ['Turn off my morning alarm', [['stop', { snoozed: true, ids: ['daily'] }]]], ["Turn off today's alarm", [['stop', { snoozed: true, ids: ['daily'] }]]], ['Turn off my morning alarms', [['cancel', ['daily']]]],
    ['Cancel my 7 AM alarm', [['cancel', ['daily']]]], ['Turn off my 7 pm alarm', [['cancel', ['late']]]], ["Turn off tomorrow's alarm", []],
  ] as const) {
    const alarms = goingOff({ ringing, list })
    const { lane } = laneWith(() => say('Okay.'), { tools: { alarms, now } })
    await lane.converse({ text })
    assert.deepEqual(alarms.calls, calls, text)
  }
  // Beside another request, "stop the alarm" still ends the ring, and more alarms than that are said to be on.
  for (const [text, which, spoken, calls] of [
    ['Stop the alarm and turn off the lights', 'scheduled', /^Alarm off\.$/, [['stop', { snoozed: false }]]], ['Turn off the lights and stop the alarm', 'ringing', /^Alarm off\.$/, [['stop', { snoozed: false }]]],
    ['Stop the 7 a.m. alarm and turn off the lights', 'ringing', /^Alarm off\.$/, [['stop', { snoozed: true, ids: ['daily'] }]]], ['Stop the 7 AM alarm and turn off the lights', 'scheduled', /^Alarm off\.$/, [['stop', { snoozed: true, ids: ['daily'] }]]],
    ["Stop the alarm, it's 7 already", 'ringing', /^Alarm off\.$/, [['stop', { snoozed: false }]]], ['Can you make the alarm stop already', 'ringing', /^Alarm off\.$/, [['stop', { snoozed: false }]]],
    ['Stop the alarm and turn off the two lights', 'ringing', /^Alarm off\.$/, [['stop', { snoozed: false }]]], ["I don't want this alarm, make it stop", 'ringing', /^Alarm off\.$/, [['stop', { snoozed: false }]]],
    ['Stop the alarm but leave the lights on', 'ringing', /^Alarm off\.$/, [['stop', { snoozed: false }]]], ['Set a timer for an hour and 20 minutes and stop the alarm', 'scheduled', /^Alarm off\.$/, [['stop', { snoozed: false }]]],
    ['Stop the alarm and cancel my 7 PM alarm', 'ringing', /^Alarm off\. I haven't canceled any alarms/, [['stop', { snoozed: false }]]], ['Turn off my alarms for me please buddy', 'ringing', /^Alarm off\. I haven't canceled any alarms/, [['stop', { snoozed: true }]]],
  ] as const) {
    const alarms = goingOff({ ringing, list })
    const { lane } = laneWith(() => callTools(['cancel_alarms', { which }]), { tools: { alarms, now } })
    assert.match((await lane.converse({ text })).speech, spoken, `${text} ${which}`)
    assert.deepEqual(alarms.calls, calls, `${text} ${which}`)
  }
  // Words that pick among alarms, or spare one, stop nothing until it is clear which: the model's choice is not enough.
  const stopSound = ['play', { what: 'stop' }] as [string, any]
  for (const text of ['Turn off my 7 and 8 alarms', 'Turn off my 8 and 9 alarms', 'Turn off my alarms, keep just this one', 'Turn off my alarms, keep it on', 'Turn off my alarms except weekdays', 'Turn off my alarms but keep 7 AM', 'Turn off my alarms, but leave the 7 AM on', 'Turn off my alarms except the one that is set for 7 AM',
    'Turn off my alarms. Keep the 7 AM.', 'Turn off my alarms, not the 7 AM one', 'Turn off my alarms and set the 7 AM back on', 'Turn off all the alarms but the 7', 'Turn off everything but leave the 7 AM on',
    "Don't turn off the alarm, turn off the TV", 'Let the alarm ring and stop the TV', 'Turn off the 8', "Turn off my alarms but don't touch the ringing alarm", 'Stop the music, I still want the alarm',
    'Let it ring and stop the music', "Don't stop it, turn off the music", 'Ignore the alarm and stop the music', 'Stop the music without turning off the alarm', 'Cancel my work alarm for good', 'Turn off the other alarms for good', 'Stop the 9 AM alarm and turn off the lights']) {
    for (const call of [['cancel_alarms', { which: 'ringing' }], ['cancel_alarms', { which: 'scheduled' }], stopSound] as [string, any][]) {
      const alarms = goingOff({ ringing, list })
      const { lane } = laneWith(() => callTools(call), { tools: { alarms, now } })
      const reply = await lane.converse({ text })
      assert.match(reply.speech, /^(?:Which alarm|I haven.t canceled)/, `${text} ${JSON.stringify(call)}`)
      assert.deepEqual(alarms.calls, [], `${text} ${JSON.stringify(call)}`)
    }
  }
  // Left ringing, the TV he named still stops.
  const tv = goingOff({ ringing, list })
  const before = fake.calls.length
  await laneWith(() => callTools(['home_control', { domain: 'media_player', service: 'media_stop', entity_id: ['media_player.tv'] }]), { tools: { alarms: tv, now } }).lane.converse({ text: 'Let the alarm ring and stop the TV' })
  assert.deepEqual([tv.calls, fake.calls.slice(before).map((c) => c.data.entity_id)], [[], ['media_player.tv']])
  // Written with a comma, as speech is, it is the same request.
  for (const which of ['ringing', 'scheduled']) {
    for (const [text, ids] of [['Turn off the lights, and stop the alarm', undefined], ['Turn off the lights, then stop the 7 AM alarm', ['daily']]] as const) {
      const alarms = goingOff({ ringing, list })
      const { lane } = laneWith(() => callTools(['cancel_alarms', { which }]), { tools: { alarms, now } })
      assert.equal((await lane.converse({ text })).speech, 'Alarm off.', `${text} ${which}`)
      assert.deepEqual(alarms.calls.map((c: any) => [c[0], c[1].ids]), [['stop', ids]], `${text} ${which}`)
    }
  }
  // A plain stop of the alarm wins over what follows it, and a schedule he named beside it is said to be still on.
  for (const call of [['cancel_alarms', { which: 'ringing' }], ['cancel_alarms', { which: 'scheduled' }], stopSound] as [string, any][]) {
    const alarms = goingOff({ ringing, list })
    const { lane } = laneWith(() => callTools(call), { tools: { alarms, now } })
    assert.match((await lane.converse({ text: 'Turn off the alarm and the 8 AM alarm' })).speech, /^Alarm off\. I haven't canceled any alarms/)
    assert.deepEqual(alarms.calls.map((c) => c[0]), ['stop'])
  }
  // Anything else he adds to a stop is not a reason to leave the only alarm ringing, whichever tool the model picks.
  const PLAIN = /wake-up|\bjust\b|, (?:let|stay|I have)/
  for (const text of ['Stop that fucking alarm', 'Turn off my wake-up alarm', 'Turn off the bedroom alarm', 'Stop the alarm, five more minutes', "Turn off the alarm, there's no work today", "Stop the alarm it's late",
    'Turn off the alarm and start my morning routine', "Stop the alarm and don't turn it back on", 'Turn off the alarm and add eggs to my list for tomorrow', "Stop the one that's ringing", 'Stop the alarm right this second',
    'Turn off just this alarm', 'Turn off just the alarm', 'Turn off only this one, the alarm', 'Stop the alarm, let me rest', 'Stop the alarm, I have to leave the house', 'Stop the alarm, stay quiet', 'Turn off my alarm so I can rest', 'Stop the alarms, let me rest']) {
    const tools = [['cancel_alarms', { which: 'ringing' }], stopSound, ...(PLAIN.test(text) ? [['cancel_alarms', { which: 'scheduled' }]] : [])]
    for (const call of tools as [string, any][]) {
      const alarms = goingOff({ ringing, list })
      const { lane } = laneWith(() => callTools(call), { tools: { alarms, now } })
      assert.equal((await lane.converse({ text })).speech, 'Alarm off.', text)
      assert.deepEqual(alarms.calls.map((c) => c[0]), ['stop'], text)
    }
  }
  // Stopped, and told the others are still on, whichever way the model calls it.
  for (const which of ['ringing', 'scheduled']) {
    const alarms = goingOff({ ringing, list })
    const { lane } = laneWith(() => callTools(['cancel_alarms', { which }]), { tools: { alarms, now } })
    assert.match((await lane.converse({ text: 'Stop the alarm and cancel all my alarms' })).speech, /^Alarm off\. I haven't canceled any alarms/)
    assert.deepEqual(alarms.calls.map((c) => c[0]), ['stop'])
  }
  // Asked which to turn off, naming the one ringing ends that ring; its schedule stays.
  const asked = goingOff({ ringing, list })
  const answers = laneWith(() => callTools(['cancel_alarms', { which: 'ringing' }]), { tools: { alarms: asked, now } })
  assert.match((await answers.lane.converse({ text: 'Turn off my 7 and 8 alarms', conversationId: 'c' })).speech, /^Which alarm should I turn off/)
  await answers.lane.converse({ text: 'The 7 AM one', conversationId: 'c' })
  assert.deepEqual(asked.calls, [['stop', { snoozed: true, ids: ['daily'] }]])
  for (const text of ['The ringing one', 'This one', "The one that's ringing"]) {
    for (const which of ['ringing', 'scheduled']) {
      const alarms = goingOff({ ringing, list })
      const { lane } = laneWith(() => callTools(['cancel_alarms', { which }]), { tools: { alarms, now } })
      await lane.converse({ text: 'Turn off my 7 and 8 alarms', conversationId: 'c' })
      assert.equal((await lane.converse({ text, conversationId: 'c' })).speech, 'Alarm off.', `${text} ${which}`)
      assert.deepEqual(alarms.calls.map((c) => c[0]), ['stop'], `${text} ${which}`)
    }
  }
  // Named, it ends that ring and no other, and one that just ended does not cost its schedule.
  const pair = { ringing: async () => ({ ...QUIET_ROOM, active: true, sounding: ['daily'], snoozed: ['early'] }), list: () => ({ alarms: [...list().alarms, { id: 'early', enabled: true, time: '06:55', days: ['thu'] }] }) }
  for (const stopRinging of [undefined, async () => ({ ok: true, none: true, stopped: [], unconfirmed: [] })]) {
    const alarms = goingOff({ ...pair, ...(stopRinging && { stopRinging }) })
    const { lane } = laneWith(() => 'hang', { tools: { alarms, now } })
    assert.equal((await lane.converse({ text: 'Stop the 6:55 AM alarm' })).speech, stopRinging ? 'No alarm is ringing.' : 'Alarm off.')
    assert.deepEqual(alarms.calls, stopRinging ? [] : [['stop', { snoozed: true, ids: ['early'] }]])
  }
})

test('a stop said beside anything else ends the ring before the model answers, and the model only does the rest', async () => {
  const ringing = async () => ({ ...QUIET_ROOM, active: true, sounding: ['daily'] })
  const list = () => ({ timeZone: { ha: 'UTC' }, sync: { ok: true }, alarms: [{ id: 'daily', enabled: true, time: '07:00', days: ['thu'], nextAt: '2026-12-03T07:00:00Z', ring: { state: 'ringing' } }, { id: 'late', enabled: true, time: '08:00', date: '2026-11-27', nextAt: '2026-11-27T08:00:00Z' }] })
  const now = () => Date.parse('2026-11-26T07:00:30Z')
  const ask = async (text, reply, over = {}) => {
    const alarms = goingOff({ ringing, list, ...over })
    const { lane, model, reminders } = laneWith(typeof reply === 'function' ? reply : (_, n) => (n ? say('Okay.') : reply), { tools: { alarms, now }, capMs: 1_500 })
    const { speech, continueConversation } = await lane.converse({ text })
    return { speech, continueConversation, reminders, calls: alarms.calls.map((c) => c[0]), model }
  }
  // Said without the word "alarm" too, and with any tool or none.
  for (const text of ['Turn it off, I have another alarm at 8', 'Stop, I have another alarm at 8', 'Turn it off but leave the 8 AM on', "The 7 o'clock alarm is ringing, stop it", "I'm awake, stop the alarm", 'That alarm is loud, turn it off',
    'Stop the alarm not the noise', 'Stop the alarm not the music', 'Stop the alarm but keep the brown noise on', 'Stop the alarm but keep my 8 AM alarm', 'Shut the alarm up, it is late']) {
    for (const reply of [callTools(['cancel_alarms', { which: 'ringing' }]), callTools(['cancel_alarms', { which: 'scheduled' }]), callTools(['play', { what: 'stop' }]), say('Okay.'), say("I've stopped the alarm.")]) {
      const before = fake.calls.length
      const r = await ask(text, reply)
      assert.deepEqual([r.speech, r.calls], ['Alarm off.', ['stop']], text)
      assert.equal(fake.calls.length, before, `${text}: the sound under it was touched`)
    }
  }
  // Nothing else asked: no model at all.
  for (const text of ['Just stop', 'Oh, and just stop the alarm', 'Stop it, stop it, turn off the alarm']) {
    const r = await ask(text, 'hang')
    assert.deepEqual([r.speech, r.calls, r.model.requests.length], ['Alarm off.', ['stop'], 0], text)
  }
  // The new alarm is set, and one the model did not set is not passed over.
  const setCall = callTools(['set_alarm', { alarms: [{ minutes: 30 }] }])
  for (const text of ['Stop the alarm and wake me up in 30 minutes', 'Turn off the alarm and set one for 30 minutes', 'Turn it off and wake me in 30 minutes']) {
    const r = await ask(text, setCall)
    assert.match(r.speech, /^Alarm off\. Alarm set for [^.]+\.$/, text)
    assert.deepEqual(r.calls, ['stop', 'set'], text)
    assert.ok(!r.model.requests[0].body.tools.some((t) => t.function.name === 'cancel_alarms'))
    const both = await ask(text, (_, n) => (n ? setCall : callTools(['cancel_alarms', { which: 'ringing' }])))
    assert.deepEqual([both.speech, both.calls], [r.speech, r.calls], text)
    for (const reply of [() => say("Okay, I'll wake you."), () => callTools(['play', { what: 'stop' }])]) {
      const missed = await ask(text, reply)
      assert.deepEqual([missed.speech, missed.calls], ["Alarm off. I couldn't set a speaker alarm.", ['stop']], text)
    }
  }
  assert.equal((await ask('Stop, I set another alarm for 8', say('Okay.'))).speech, 'Alarm off.')
  // A model that is down or never answers costs only the rest.
  const down = await ask('Stop the alarm and tell me a joke', 'hang')
  assert.match(down.speech, /^Alarm off\. \S/)
  assert.deepEqual(down.calls, ['stop'])
  // What else he asked is answered, a question back included.
  assert.equal((await ask('Stop the alarm and tell me if it will rain', say('No rain today.'))).speech, 'Alarm off. No rain today.')
  const back = await ask('Stop the alarm and remind me to call Bob', say('When should I remind you?'))
  assert.deepEqual([back.speech, back.continueConversation], ['Alarm off. When should I remind you?', true])
  // Asked about his alarms, he hears them from the list, whether or not the model looked.
  for (const [text, spoken] of [['Stop the alarm, do I have any other alarms?', /^Alarm off\. You have 2 alarms set for 8:00 AM tomorrow and 7:00 AM December 3\.$/], ["Stop the alarm. When's my next alarm?", /^Alarm off\. Your next scheduled alarm is at 8:00 AM tomorrow\.$/],
    ["Turn it off. When's my next alarm?", /^Alarm off\. Your next scheduled alarm is at 8:00 AM tomorrow\.$/]] as const) {
    for (const reply of [callTools(['list_alarms', {}]), say('Your next alarm is at 9.')]) assert.match((await ask(text, reply)).speech, spoken, text)
  }
  const left = await ask('Cancel my 8 AM alarm. What alarms do I have left?', (_, n) => (n ? say('You have two alarms.') : callTools(['cancel_alarms', { which: 'scheduled' }], ['list_alarms', {}])), { ringing: async () => QUIET_ROOM })
  assert.match(left.speech, /You have 2 alarms set for .* Which alarm should I cancel/)
  assert.deepEqual(left.calls, [])
  // Telling it to leave the alarm on, or a stop that is about something else, stops no alarm.
  for (const text of ['Stop, leave the alarm on', "I'm up, leave the alarm on", 'The TV is loud, turn it off', 'My 8 AM alarm is too early, turn it off', "I'm awake, turn off the brown noise", "Don't stop the alarm", 'Set a timer for 5 minutes']) {
    assert.deepEqual((await ask(text, say('Okay.'))).calls, [], text)
  }
  assert.deepEqual((await ask('The TV is loud, turn it off', callTools(['home_control', { domain: 'media_player', service: 'media_pause', entity_id: ['media_player.tv'] }]))).calls, [])
  // Not one to carry out now, whatever rings.
  for (const text of ['If it rains, turn off the alarm', 'When I say good night, stop the alarm', 'In five minutes, stop the alarm', 'Remind me at 9 to eat and turn off the alarm', 'How do I turn off the alarm']) {
    assert.deepEqual((await ask(text, say('Okay.'))).calls, [], text)
  }
  // Both, when he said both.
  const quieted = fake.calls.length
  assert.deepEqual((await ask('Stop the alarm and the brown noise', callTools(['play', { what: 'stop' }]))).calls, ['stop'])
  assert.ok(fake.calls.length > quieted)
  const music = await ask('Stop the alarm, stop the music', callTools(['play', { what: 'stop' }]))
  assert.deepEqual([music.calls, music.model.requests.length], [['stop'], 1])
  // A chat waiting on his answer gets the rest of what he says, and keeps waiting after a bare stop.
  const sent = []
  const alarms = goingOff({ ringing, list })
  const { lane } = laneWith(() => say('Okay.'), { tools: { alarms, now }, continueChat: async (m) => { sent.push(m.heard) } })
  lane.expectFollowUp({ satellite: 'assist_satellite.totem_voice', threadId: 'chat-1' })
  const hear = (text) => lane.converse({ text, satelliteId: 'assist_satellite.totem_voice' })
  assert.equal((await hear('Oh, just stop the alarm')).speech, 'Alarm off.')
  assert.deepEqual(sent, [])
  assert.equal((await hear('Stop the alarm, and yes, send it')).speech, 'Alarm off. On it.')
  assert.deepEqual([sent, alarms.calls.map((c) => c[0])], [['Stop the alarm, and yes, send it'], ['stop', 'stop']])
  // Slow to confirm: he is told so, and the rest is not held up.
  const slow = await ask('Stop the alarm and tell me if it will rain', say('No rain today.'), { stopRinging: async () => ({ ok: false }) })
  assert.equal(slow.speech, "I'm still trying to stop the alarm. No rain today.")
  // A sleep sound's word in a question, or asked to play, is not what he stops.
  for (const text of ['Totem stop, is it going to rain?', 'Stop, tell me if it will rain', 'Stop, will it rain today']) {
    const r = await ask(text, (_, n) => (n ? say('No rain today.') : callTools(['play', { what: 'stop' }])))
    assert.deepEqual(r.calls, ['stop'], text)
    assert.match(r.speech, /^Alarm off\./, text)
  }
  // The duration he gave is what is set, whatever clock time the model worked out.
  for (const text of ['Stop the alarm and wake me up in 30 minutes', 'Stop the alarm and set another one for 30 minutes']) {
    const set = []
    await ask(text, callTools(['set_alarm', { alarms: [{ time: '19:30' }] }]), { setVoice: async (items) => { set.push(items); return { synced: true, timeZone: 'UTC', alarms: [] } } })
    assert.deepEqual(set, [[{ minutes: 30 }]], text)
  }
  // Told to keep the one ringing, or to stop it only on a condition, Totem does not stop it by itself.
  for (const text of ['Turn it off, but keep the 7 AM alarm ringing', 'Turn it off but leave the seven on', 'Turn off the alarm, but only if it is after eight', 'Stop the alarm, unless it is Saturday', 'Stop the alarm but not until 8']) {
    assert.deepEqual((await ask(text, say('Okay.'))).calls, [], text)
  }
  // About the alarms alone, no model answers; beside something else, its own claims and times are not said.
  for (const text of ["Stop the alarm. When's my next alarm?", 'Stop the alarm and tell me when my next alarm is', 'Stop the alarm, tell me when the next alarm is']) {
    const r = await ask(text, say("Everything's canceled."))
    assert.deepEqual([r.speech, r.model.requests.length], ['Alarm off. Your next scheduled alarm is at 8:00 AM tomorrow.', 0], text)
  }
  assert.match((await ask('Stop the alarm. Is my 8 AM alarm still on?', 'hang')).speech, /^Alarm off\. You have 2 alarms set for /)
  for (const reply of ["It's at 9 AM. No rain today.", "Everything's canceled. No rain today."]) {
    assert.equal((await ask("Stop the alarm. When's my next alarm, and will it rain?", say(reply))).speech, 'Alarm off. Your next scheduled alarm is at 8:00 AM tomorrow. No rain today.', reply)
  }
  // Another one still ringing is still said to be.
  const pair = () => ({ ...list(), alarms: [{ ...list().alarms[0] }, { id: 'early', enabled: false, time: '06:59', date: '2026-11-26', ring: { state: 'ringing' } }] })
  const other = await ask('Stop the 7 AM alarm. Do I have any other alarms?', say('No.'), { list: pair, ringing: async () => ({ ...QUIET_ROOM, active: true, sounding: ['daily', 'early'] }) })
  assert.match(other.speech, /^Alarm off\. One alarm is ringing\. /)
  for (const text of ['Stop the alarm and tell me my next alarm', 'Stop the alarm and tell me what alarms I have', 'Stop the alarm and tell me when the next one is', 'Turn it off. Is there another one?', 'Turn off the alarm. Did I set any others?']) {
    assert.match((await ask(text, 'hang')).speech, /^Alarm off\. (?:You have 2 alarms set for|Your next scheduled alarm is at) /, text)
  }
  // A reminder or a timer beside the new alarm is made as well.
  const bob = await ask('Stop the alarm, wake me up in 30 minutes and remind me to call Bob at noon', (_, n) => (n ? say('Reminder set.') : callTools(['set_alarm', { alarms: [{ minutes: 30 }] }], ['remind', { text: 'Call Bob', at: '2026-11-26T12:00' }])))
  assert.match(bob.speech, /^Alarm off\. Alarm set for [^.]+\. Reminder set\.$/)
  assert.equal(bob.reminders.length, 1)
  // A bare "it" stops the one ringing whatever he says of the others.
  for (const text of ['Turn it off, just this one', 'Turn it off and leave the rest on', 'Turn it off, leave my next alarm on', "Turn it off, that's my weekday alarm", "Turn it off, I'm already up from the first alarm", "I'm awake, I have another alarm at 8", "Turn it off, you're going to wake us all up", 'I said stop the alarm']) {
    assert.deepEqual([(await ask(text, say('Okay.'))).speech], ['Alarm off.'], text)
  }
  for (const text of ["I'm awake, but keep ringing until my wife's up", "I'm up, leave it on for Anna", 'The coffee maker is on, turn it off', 'Turn off the alarm, in five minutes', 'Give me five minutes and then stop the alarm', 'As soon as I say good morning, stop the alarm']) {
    assert.deepEqual((await ask(text, say('Okay.'))).calls, [], text)
  }
  assert.equal((await ask('Stop the alarm, what is it like out?', say('Your alarm is off, the lights are on, and it is 54 degrees.'))).speech, 'Alarm off. The lights are on. It is 54 degrees.')
  for (const text of ['Turn it off and stop the music', 'Turn off the alarm and pause the podcast']) {
    const quiet = fake.calls.length
    assert.deepEqual((await ask(text, callTools(['play', { what: 'stop' }]))).calls, ['stop'], text)
    assert.ok(fake.calls.length > quiet, text)
  }
  // A length of time that belongs to what he asks next holds no stop.
  for (const text of ['Stop the alarm. In 30 minutes, wake me up again.', 'Turn it off. In half an hour, wake me up.', 'Stop the alarm and wake me up again, in 30 minutes']) {
    const r = await ask(text, setCall)
    assert.match(r.speech, /^Alarm off\. Alarm set for [^.]+\.$/, text)
    assert.deepEqual(r.calls, ['stop', 'set'], text)
  }
  for (const text of ['Stop the alarm. In an hour, remind me to call Bob.', 'Stop the alarm, wait five minutes and then turn on the lights', 'Turn off the alarm, give me the weather and then turn on the lights', 'Wait, stop the alarm and then turn on the lights']) {
    assert.deepEqual((await ask(text, say('Okay.'))).calls, ['stop'], text)
  }
  // Named by its time, the one ringing stops whatever comes with it.
  for (const next of ['remind me to call Bob at noon', 'in an hour remind me to eat', 'leave the 8 AM on', 'I have another alarm at 8', 'keep my other alarms on', 'wake me up in 30 minutes']) {
    for (const text of [`Stop the 7 AM alarm, ${next}`, `Stop the 7 AM alarm and ${next}`]) assert.deepEqual((await ask(text, say('Okay.'))).calls, ['stop'], text)
  }
  assert.deepEqual((await ask('Tomorrow wake me at 9, stop the alarm', say('Okay.'))).calls, ['stop'])
  // Complaining that it keeps ringing is not asking it to.
  for (const text of ['You keep ringing, turn it off', "Stop, don't keep ringing", "Turn it off, don't let it keep ringing"]) {
    assert.deepEqual((await ask(text, say('Okay.'))).speech, 'Alarm off.', text)
  }
  // However he asks for the new alarm, one that was not set is not passed over.
  for (const text of ['Turn it off, but wake me up in 30 minutes', 'Stop the alarm, but wake me up in 30 minutes', 'Turn it off, I need to set an alarm for 8:30', "Stop the alarm, I'd like to set one for 8:30", "Turn it off and let's set an alarm for 8:30"]) {
    for (const reply of [say("Okay, you're set for 8:30."), say('Your alarm is set for 8:30.'), callTools(['remind', { text: 'Wake up', at: '2026-11-26T08:30' }])]) {
      const r = await ask(text, reply)
      assert.deepEqual([r.speech, r.reminders], ["Alarm off. I couldn't set a speaker alarm.", []], text)
    }
  }
  // Asked for however he puts it, one the model only promised is owned up to.
  for (const text of ['Turn it off and in 30 minutes wake me up again', 'Turn it off and make sure you wake me up in 30 minutes', 'Stop the alarm and tomorrow wake me up at 9', 'Turn it off and in an hour set another alarm', 'Turn it off and in 10 minutes wake me up', 'Turn it off, tomorrow wake me up at 9', 'Turn it off, you can wake me up at 8:30', "Turn it off, I'll need you to wake me up at 8:30", 'Stop the alarm and at 8:30 wake me up']) {
    for (const reply of [say("I'll wake you up."), (_, n) => (n ? say("I'll wake you up.") : callTools(['remind', { text: 'Wake up', minutes: 30 }]))]) {
      const r = await ask(text, reply)
      assert.deepEqual([r.speech, r.reminders], ["Alarm off. I couldn't set a speaker alarm.", []], text)
    }
  }
  for (const text of ['Turn it off and in 30 minutes wake me up again', 'Stop the alarm and wake me up']) {
    assert.equal((await ask(text, say("I'll wake you up. Anything else?"))).speech, "Alarm off. I couldn't set a speaker alarm.", text)
    assert.equal((await ask(text, say('What time should I wake you?'))).speech, 'Alarm off. What time should I wake you?', text)
  }
  // However he asks, a promise with no alarm behind it is not spoken.
  for (const text of ['Turn it off, I need to get up at 8:30', 'Turn it off, get me up in 30 minutes', 'Turn it off and give me 10 more minutes']) assert.equal((await ask(text, say("Okay, I'll wake you then."))).speech, "Alarm off. I couldn't set a speaker alarm.", text)
  // "Still" asks for one as much as it asks about one.
  for (const text of ['Turn it off but still wake me up in 30 minutes', 'Stop the alarm and still wake me up at 7:30', 'Turn it off, but can you still wake me up at 7:30', 'Turn it off, will you still wake me up in 30 minutes']) {
    assert.equal((await ask(text, say("Sure, I'll still wake you up."))).speech, "Alarm off. I couldn't set a speaker alarm.", text)
    assert.deepEqual((await ask(text, setCall)).calls, ['stop', 'set'], text)
  }
  assert.equal((await ask('Turn it off, I have another alarm at 8', say('Your 8 AM alarm is still set.'))).speech, 'Alarm off.')
  // Speaking of an alarm that is set is not asking for one.
  for (const text of ['Turn it off, I have set another alarm for 8', 'Stop the alarm, I have set one for 8', 'Turn it off, why did you wake me up', "Turn it off, you're supposed to wake me up at 8", 'Turn it off, Anna will wake me up']) {
    assert.equal((await ask(text, say('Okay.'))).speech, 'Alarm off.', text)
  }
  for (const text of ['Stop the alarm. Do I have any more?', 'Stop the alarm. How many do I have left?', 'Stop the alarm. What do I have set for tomorrow?']) assert.match((await ask(text, 'hang')).speech, /^Alarm off\. You have 2 alarms set for /, text)
  assert.deepEqual((await ask('Turn off the alarm, in five minutes, please', say('Okay.'))).calls, [])
  assert.deepEqual((await ask('Stop the music, the alarm needs to keep ringing', say('Okay.'))).calls, [])
  assert.equal((await ask("Stop the alarm. What's on my calendar today?", say("Everything's canceled. You have the dentist at 3."))).speech, 'Alarm off. You have the dentist at 3.')
  assert.equal((await ask("Stop the alarm. When's my next alarm? What's on my calendar?", say("It's at 9 a.m. You have the dentist at 3."))).speech, 'Alarm off. Your next scheduled alarm is at 8:00 AM tomorrow. You have the dentist at 3.')
  assert.match((await ask("Stop the alarm. When's my next alarm, and do I have a game tonight?", say("Yes, against Lincoln. It's at 7 PM."))).speech, /tomorrow\. Yes, against Lincoln\. It's at 7 PM\.$/)
  const hushed = fake.calls.length
  await ask('Stop the alarm and turn off the music so I can sleep', callTools(['play', { what: 'stop' }]))
  assert.ok(fake.calls.length > hushed)
  // What he asks of his alarms is answered from the list, never by a time or a "no" of the model's own.
  const two = 'Alarm off. You have 2 alarms set for 8:00 AM tomorrow and 7:00 AM December 3.'
  const next = 'Alarm off. Your next scheduled alarm is at 8:00 AM tomorrow.'
  const wrong = []
  const looked = (text) => (_, n) => (n ? say(text) : callTools(['list_alarms', {}]))
  for (const [text, reply, spoken] of [
    ['Stop the alarm. What time is the next one set for?', "It's at 9 AM.", next],
    ['Stop the alarm. Are the others still on?', "They're all off.", two],
    ['Stop the alarm. Do I have another one tomorrow?', 'No.', two],
    ['Stop the alarm. Is there another one after this?', 'No.', two],
    ['Turn it off. What time did you set my alarm for?', '8 AM tomorrow.', two],
    ["Stop the alarm. When's my next alarm? Will it rain?", 'You have two alarms, and the next one is at 9 AM. No rain today.', `${next} No rain today.`],
    ["Stop the alarm. When's my next alarm? Will it rain?", 'You have two alarms. The next one is at 9 AM. No rain today.', `${next} No rain today.`],
    ['Stop the alarm. Are the others still on? Will it rain?', "They're all off. No rain today.", `${two} No rain today.`],
    ["Stop the alarm. Is it going to rain? When's my next alarm?", "No. It's at 9 AM.", `${next} No.`],
    ['Stop the alarm. Do I have anything set for 8 AM tomorrow?', 'You have an alarm set for 8 AM tomorrow.', two],
    ['Stop the alarm. Can you confirm my next alarm is at 8?', 'Your next alarm is at 9 AM tomorrow.', next],
    ['Stop the alarm. Will you still wake me up at 8?', "Yes, I'll wake you at 9 AM.", two],
    ['Stop the alarm. Do I have anything set before 9?', 'Yes, you have an alarm at 8 AM.', two],
    ['Stop the alarm. Will you still wake me up tomorrow?', "Yes, I'll wake you at 9 AM.", two],
    ['Stop the alarm. Will you still wake me up tomorrow?', 'Your alarm is set for 9 AM tomorrow.', two],
    ['Stop the alarm. How long until my next alarm?', 'Your next alarm is in 25 hours.', next],
    ['Stop the alarm. Will I still wake up on time tomorrow?', 'Yes, your alarm is at 9 AM.', `${two} Yes.`],
    ['Stop the alarm. What time am I waking up tomorrow?', 'Your next alarm is in 25 hours.', two],
    // Another of something else is the model's to answer.
    ['Stop the alarm. Do I have another meeting today?', 'Yes, at 3 PM.', 'Alarm off. Yes, at 3 PM.'],
    ["Stop the alarm. When's my next meeting, and is there another one tomorrow?", "It's at 3 PM. There's another one at 9 tomorrow.", "Alarm off. It's at 3 PM. There's another one at 9 tomorrow."],
    ["Stop the alarm. When's my next meeting? Tell me when the next one is.", "It's at 3 PM.", "Alarm off. It's at 3 PM."],
    ["Stop the alarm. When's my next alarm? Are the other lights off?", 'You have two alarms. The other lights are off.', `${next} The other lights are off.`],
    ['Stop the alarm. Is the next bus on time?', "It's on time.", "Alarm off. It's on time."],
    ['Stop the alarm. Do I have anything left on my calendar today?', 'Yes, the dentist at 3 PM.', 'Alarm off. Yes, the dentist at 3 PM.'],
    ['Stop the alarm. What do I have set up with Bob tomorrow?', 'Lunch at noon.', 'Alarm off. Lunch at noon.'],
    ["Stop the alarm. When's my next alarm, and do I have a game tonight?", "Yes. It's at 7 PM.", `${next} Yes. It's at 7 PM.`],
    ['Stop the alarm. Do I have anything left to do today?', 'Two tasks.', 'Alarm off. Two tasks.'],
    ["Stop the alarm. What's the next one on my calendar?", 'The dentist at 3 PM.', 'Alarm off. The dentist at 3 PM.'],
    ["Stop the alarm. When's my next alarm, and what's my first meeting?", "It's at 9 AM with Bob.", `${next} It's at 9 AM with Bob.`],
    ['Stop the alarm. Is my dentist appointment still on for today?', 'It was canceled.', 'Alarm off. It was canceled.'],
    ['Turn it off. Is school still on today?', "No, it's canceled.", "Alarm off. No, it's canceled."],
    ['Stop the alarm. Are the lights on in the bedroom?', "They're all off.", "Alarm off. They're all off."],
    ['Stop the alarm. Are the other lights still on?', "They're all off.", "Alarm off. They're all off."],
  ] as const) {
    for (const r of [say(reply), looked(reply)]) {
      const got = (await ask(text, r)).speech
      if (got !== spoken) wrong.push(`${text} (${reply}) -> ${got}`)
    }
  }
  // Told to wait, it waits; "wait" alone, or a wait that belongs to something else, holds nothing.
  for (const text of ['Wait until 7:05 and then turn it off', 'Let it ring a little longer and then turn it off', 'Wait a bit, then stop the alarm', 'Give it five more minutes and then stop the alarm', 'Let it play for a minute, then turn off the alarm']) {
    const got = await ask(text, say('Okay.'))
    if (got.calls.length) wrong.push(`${text} -> ${got.calls}`)
  }
  for (const text of ['Wait, stop the alarm', "Turn it off, there's no need to keep ringing", "I'm up, no need to keep ringing", 'Stop the alarm, start the coffee maker, give it five minutes and then turn it off', 'Stop the alarm, wait a minute and then turn on the lights', 'Give me the weather and then stop the alarm', 'Let me sleep, turn it off', 'Turn it off, let me sleep a little longer']) {
    const got = await ask(text, say('Okay.'))
    if (`${got.calls}` !== 'stop') wrong.push(`${text} -> ${got.calls}`)
  }
  for (const [text, both] of [['Stop, the music can stop too', true], ['Stop the alarm, the music can keep playing', false], ['Stop the alarm, the brown noise can continue', false]] as const) {
    const played = fake.calls.length
    await ask(text, callTools(['play', { what: 'stop' }]))
    if (fake.calls.length > played !== both) wrong.push(text)
  }
  assert.deepEqual(wrong, [])
  // Each alarm he asks for keeps its own time, and the duration counts wherever he says it.
  for (const [text, times, sent] of [
    ['Set an alarm for 8 and set another one for 30 minutes', [{ time: '08:00' }, { minutes: 30 }], [{ time: '08:00' }, { minutes: 30 }]],
    ['Set a timer, set it for 30 minutes, and wake me up at eight', [{ time: '08:00' }], [{ time: '08:00' }]],
    ['Wake me up in 30 minutes and again at 8 AM', [{ minutes: 30 }, { time: '08:00' }], [{ minutes: 30 }, { time: '08:00' }]],
    ['Wake me up in 30 minutes and again at 8', [{ time: '19:30' }, { time: '08:00' }], [{ minutes: 30 }, { time: '08:00' }]],
    ['Set an alarm for 30 minutes from now and one for 8:30', [{ minutes: 30 }, { time: '08:30' }], [{ minutes: 30 }, { time: '08:30' }]],
    ['Wake me up in 30 minutes, actually make it 8:30', [{ time: '08:30' }], [{ time: '08:30' }]],
    ['Set an alarm for 30 minutes, no, 8:30 AM', [{ time: '08:30' }], [{ time: '08:30' }]],
    ['Wake me up in 30 minutes. Sorry, I mean quarter past eight.', [{ time: '08:15' }], [{ time: '08:15' }]],
    ['Wake me in 30 minutes and again at one', [{ minutes: 30 }, { time: '13:00' }], [{ minutes: 30 }, { time: '13:00' }]],
    ['Wake me in 30 minutes and again at one', [{ time: '13:00' }], [{ time: '13:00' }]],
    ['Wake me in 30 minutes and again at one thirty', [{ time: '13:30' }], [{ time: '13:30' }]],
    ['Wake me up in 30 minutes and again at 8 30', [{ minutes: 30 }, { time: '08:30' }], [{ minutes: 30 }, { time: '08:30' }]],
    ['Wake me up in 30 minutes and again at 8 30', [{ time: '08:30' }], [{ time: '08:30' }]],
    ['Wake me up in 30 minutes and again at half past seven', [{ time: '19:30' }], [{ time: '19:30' }]],
    ['Wake me up in 30 minutes and again at 8ish', [{ minutes: 30 }, { time: '08:00' }], [{ minutes: 30 }, { time: '08:00' }]],
    ['Wake me up in 30 minutes and again at dawn', [{ time: '06:40' }, { minutes: 30 }], [{ time: '06:40' }, { minutes: 30 }]],
    ['Wake me up in 30 minutes and again at the same time tomorrow', [{ time: '07:30' }, { time: '07:30', date: '2026-11-27' }], [{ minutes: 30 }, { time: '07:30', date: '2026-11-27' }]],
    ['Wake me in 30 minutes, actually make it quarter to eight in the morning', [{ time: '07:45', date: '2026-11-27' }], [{ time: '07:45', date: '2026-11-27' }]],
    ['Wake me in 30 minutes, actually make it quarter to eight', [{ time: '07:45' }], [{ time: '07:45' }]],
    ['I have to get up in 6 hours, set an alarm for dawn', [{ time: '06:40' }], [{ time: '06:40' }]],
    ['Get me up in 30 minutes', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Wake me up in 30 minutes', [{ time: '19:30', date: '2026-11-27' }], [{ minutes: 30 }]],
    ['I need to get up in 30 minutes, set an alarm', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Wake me up in 30 minutes and at quarter past eight', [{ time: '19:30' }, { time: '08:15' }], [{ minutes: 30 }, { time: '08:15' }]],
    ['Set an alarm for 30 minutes from now and tell me the forecast for tonight', [{ time: '19:30' }], [{ minutes: 30 }]],
    ["Wake me up in 30 minutes and tell me what's on my calendar this morning", [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Stop the alarm and wake me up in 30 minutes. Will it rain tomorrow?', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Wake me up in 30 minutes and tomorrow morning', [{ minutes: 30 }, { time: '07:00' }], [{ minutes: 30 }, { time: '07:00' }]],
    ['Set an alarm. Wake me up in 30 minutes.', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Set an alarm for 30 minutes from now, actually make that 8:30', [{ time: '08:30' }], [{ time: '08:30' }]],
    ['Set an alarm for 30 minutes from now and another at 8:30', [{ time: '08:30' }], [{ time: '08:30' }]],
    ['Set an alarm for 30 minutes from now and give me a weather update', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Set an alarm for 30 minutes from now and add a task to buy milk', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Stop the alarm and wake me up again, in 30 minutes', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Stop the alarm. In 30 minutes, wake me up again.', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['In half an hour set another alarm', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['In 30 minutes remind me to eat, and wake me up at eight', [{ time: '08:00' }], [{ time: '08:00' }]],
    ['Stop the alarm. In 30 minutes remind me to eat, and wake me up tomorrow', [{ time: '07:00' }], [{ time: '07:00' }]],
    ['Wake me up in 30 minutes, I have a meeting at 9', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Wake me up in eight hours', [{ time: '08:00' }], [{ minutes: 480 }]],
    ['I already set one for 30 minutes. Set another for 8.', [{ time: '08:00' }], [{ time: '08:00' }]],
    ['Stop the alarm, but wake me up in an hour and a half', [{ time: '20:30' }], [{ minutes: 90 }]],
    ['Stop the 7 AM alarm and wake me up in 30 minutes', [{ time: '19:30' }], [{ minutes: 30 }]],
    ['Wake me up in 30 minutes and turn this alarm off', [{ time: '19:30' }], [{ minutes: 30 }]],
  ] as const) {
    const set = []
    await ask(text, callTools(...times.map((t): [string, any] => ['set_alarm', { alarms: [t] }])), { setVoice: async (items) => { set.push(...items); return { synced: true, timeZone: 'UTC', alarms: [] } } })
    assert.deepEqual(set, sent, text)
  }
  // A question about something else is the model's to answer, and what it says of that is kept.
  for (const [text, reply, spoken] of [
    ['Stop the alarm. Do I have another meeting today?', 'Yes, one at 3 PM.', 'Alarm off. Yes, one at 3 PM.'],
    ['Stop the alarm. Is it going to be another hot day?', 'Yes, 95 degrees.', 'Alarm off. Yes, 95 degrees.'],
    ['Stop the alarm. Are the lights off?', "Yes, they're all off.", "Alarm off. Yes, they're all off."],
    ["Stop the alarm. What's it like out?", 'Your next alarm is at 9, and it is 54 degrees.', 'Alarm off. It is 54 degrees.'],
    ["Stop the alarm. When's my next alarm, and when's my dentist appointment?", "It's at 3 PM.", "Alarm off. Your next scheduled alarm is at 8:00 AM tomorrow. It's at 3 PM."],
  ]) assert.equal((await ask(text, say(reply))).speech, spoken, text)
  assert.equal((await ask("Stop the alarm. When's my next alarm? Will it rain?", say("No rain today. It's at 9 AM."))).speech, 'Alarm off. Your next scheduled alarm is at 8:00 AM tomorrow. No rain today.')
  // One he wants left snoozed is not the one ringing.
  const dozing = () => ({ ...list(), alarms: [...list().alarms, { id: 'early', enabled: true, time: '06:55', date: '2026-11-26', ring: { state: 'snoozed' } }] })
  assert.equal((await ask('Turn it off, but leave my 6:55 alarm snoozed', callTools(['cancel_alarms', { which: 'ringing' }]), { list: dozing, ringing: async () => ({ ...QUIET_ROOM, active: true, sounding: ['daily'], snoozed: ['early'] }) })).speech, 'Alarm off.')
  const playing = fake.calls.length
  assert.equal((await ask('Stop, the music can keep playing', callTools(['play', { what: 'stop' }]))).speech, 'Alarm off.')
  assert.equal(fake.calls.length, playing)
  const both = await ask("Stop the alarm and stop the music. When's my next alarm?", callTools(['play', { what: 'stop' }], ['list_alarms', {}]))
  assert.match(both.speech, /^Alarm off\. Your next scheduled alarm is at 8:00 AM tomorrow\./)
  assert.ok(fake.calls.length > playing)
  assert.equal((await ask("Stop the alarm. What's the weather?", (_, n) => (n ? say('It is sunny.') : callTools(['list_alarms', {}])))).speech, 'Alarm off. It is sunny.')
  assert.ok(!/No\.$/.test((await ask('Stop the 7 AM alarm. Do I have any other alarms?', say('No.'))).speech))
  // What he complains of not stopping is what he wants stopped.
  for (const text of ["The alarm won't stop", 'My alarm is still going off']) assert.deepEqual([(await ask(text, 'hang')).speech], ['Alarm off.'], text)
  // Only a snooze waiting: named, it ends; "stop it" is about something else.
  const snoozed = { ringing: async () => ({ ...QUIET_ROOM, snoozed: ['daily'] }) }
  assert.deepEqual((await ask('Stop the alarm and tell me if it will rain', say('No rain today.'), snoozed)).calls, ['stop'])
  assert.deepEqual((await ask('Stop it and tell me if it will rain', say('No rain today.'), snoozed)).calls, [])
})

test('every way to stop the ring works beside every other request, in any order, and costs no alarm', () => {
  const seven = { id: 'daily', time: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }
  const stops = ['stop', 'turn it off', 'stop the alarm', 'turn the alarm off', 'can you stop the alarm', "I'm up", 'stop the 7 AM alarm']
  const sets = ['wake me up in 30 minutes', 'set another one for 30 minutes', 'I need you to set an alarm for 30 minutes from now']
  const others = ['wake me at 8', "what's the weather", 'is it going to rain', 'turn on the lights', 'turn off the fan', 'play brown noise', 'remind me to call Bob at noon', 'set a timer for 10 minutes', "when's my next alarm", 'I have to leave at 7:30', 'I have another alarm at 8', 'leave the 8 AM on', 'it is too loud', 'in 30 minutes wake me up again', 'tomorrow wake me at 9']
  const ends = (text) => !stopsLater(text) && ringAsked(text, [seven], '2026-11-26')?.stop
  for (const stop of stops) for (const join of [', ', '. ', ' and ', ', then ']) {
    for (const next of [...sets, ...others]) {
      const text = `${stop}${join}${next}`
      assert.ok(ends(text), text)
      assert.ok(cancelRequest(text)?.stop !== false, text)
    }
    for (const next of sets) for (const text of [`${stop}${join}${next}`, `${next}${join}${stop}`]) {
      assert.ok(ends(text) || /\b(?:turn it off)$/.test(text), text)
      assert.ok(asksForNewAlarm(text), text)
      assert.equal(minutesFromNow(text), 30, text)
    }
  }
})

test('a time he says is the time set, and a time he never said gives way to the duration he did', async () => {
  let sent
  const alarms = goingOff({ setVoice: async (items) => { sent = items; return { synced: true, timeZone: 'UTC', alarms: [] } } })
  const tools = createVoiceTools({ home, homeReady: () => true, alarms, tz: 'UTC', now: () => Date.parse('2026-11-26T07:00:30Z') })
  const set = async (heard, item) => { await tools.call({ name: 'set_alarm', arguments: JSON.stringify({ alarms: [item] }) }, { heard }); return sent[0] }
  for (const [length, minutes] of [['30 minutes', 30], ['half an hour', 30], ['an hour and a half', 90], ['8 hours', 480]] as const) {
    for (const before of ['', 'stop the alarm and ', 'stop the 7 AM alarm and ', 'turn it off. ', 'good morning, ']) for (const after of ['', ', I have a meeting at 9', ' and remind me to call Bob at noon']) {
      for (const ask of [`wake me up in ${length}`, `set an alarm for ${length} from now`, `I need you to set one for ${length}`]) {
        for (const item of [{ minutes }, { time: '19:37' }]) assert.deepEqual(await set(before + ask + after, item), { minutes }, before + ask + after)
      }
    }
    for (const [clock, time] of [['8', '08:00'], ['eight thirty', '08:30'], ['6 PM', '18:00'], ['quarter past eight', '08:15'], ['noon', '12:00']]) {
      for (const text of [`wake me up in ${length} and again at ${clock}`, `wake me up in ${length}, actually make it ${clock}`, `set a timer, set it for ${length}, and set an alarm for ${clock}`, `stop the alarm, set one for ${length} and one for ${clock}`]) {
        assert.deepEqual(await set(text, { time }), { time }, text)
      }
    }
  }
})

test('"cancel the alarm I just set" cancels it when it is the only one, and asks when it is not', async () => {
  const one = { id: 'a', enabled: true, time: '07:30', date: '2026-11-27' }
  for (const text of ['Cancel the alarm I just set', 'Turn off the alarm you just set', 'Can you cancel all of my alarms for me', 'Goodnight, cancel all my alarms']) {
    const alarms = goingOff({ ringing: async () => QUIET_ROOM, list: () => ({ alarms: [one] }) })
    const { lane } = laneWith(() => say('Okay.'), { tools: { alarms } })
    assert.match((await lane.converse({ text })).speech, /^Canceled your /, text)
    assert.equal(alarms.calls.length, 1, text)
  }
  const two = goingOff({ ringing: async () => QUIET_ROOM })
  assert.match((await laneWith(() => say('Okay.'), { tools: { alarms: two } }).lane.converse({ text: 'Cancel the alarm I just set' })).speech, /Which alarm should I cancel\?$/)
  assert.deepEqual(two.calls, [])
  for (const text of ['Cancel the alarms I just set', 'Cancel all the alarms I just made', 'Cancel the two alarms I just set', 'Turn off the alarms you just set']) {
    const older = goingOff({ ringing: async () => QUIET_ROOM, list: () => ({ alarms: [one, { ...one, id: 'b', time: '07:45' }, { id: 'c', enabled: true, time: '06:00', days: ['mon', 'fri'] }] }) })
    assert.match((await laneWith(() => callTools(['cancel_alarms', { which: 'scheduled' }]), { tools: { alarms: older } }).lane.converse({ text })).speech, /Which alarm should I cancel/, text)
    assert.deepEqual(older.calls, [], text)
  }
})

test('beside a new alarm nothing is canceled, and that and any failure is said, whatever the model calls or claims', async () => {
  const cancelCall: [string, any] = ['cancel_alarms', { which: 'scheduled' }]
  const setCall: [string, any] = ['set_alarm', { alarms: [{ time: '08:00' }] }]
  const text = 'Cancel all my alarms and set one for 8'
  const run = async (rounds, said = "I've canceled them. Should I cancel all of them?", over = {}, ask = text) => {
    const alarms = goingOff({ ringing: async () => QUIET_ROOM, ...over })
    const { lane } = laneWith((_, n) => (rounds[n] ? callTools(...rounds[n]) : say(said)), { tools: { alarms } })
    const { speech, continueConversation } = await lane.converse({ text: ask, conversationId: 'c' })
    return { speech, continueConversation, lane, alarms, calls: alarms.calls.map((c) => c[0]) }
  }
  const told = /^Alarm set for [^.]+\. I haven't canceled any alarms\. Ask me for that on its own\.$/
  for (const rounds of [[[setCall, cancelCall]], [[setCall], [cancelCall]], [[setCall]], [[setCall, ['cancel_alarms', { which: 'ringing' }]]]]) {
    const r = await run(rounds, undefined, rounds.length === 1 && rounds[0].length === 2 && rounds[0][1][1].which === 'ringing' ? { stopRinging: async () => ({ ok: true, none: true }) } : {})
    assert.match(r.speech, told)
    assert.deepEqual([r.calls, r.continueConversation], [['set'], false])
  }
  // The rest of a longer request is still answered, without the model's word on the alarms.
  const longer = await run([[setCall]], "I've canceled them. It is sunny. Should I cancel all of them?", {}, `${text}, and what is the weather`)
  assert.match(longer.speech, /^Alarm set for [^.]+\. I haven't canceled any alarms\. Ask me for that on its own\. It is sunny\.$/)
  // However he puts the cancel and wherever it stands, he hears the old ones are still on.
  for (const ask of ['Get rid of all my alarms and set one for 8, and what is the weather', 'Erase all my alarms and set one for 8', 'Cancel all my alarms and set one for 8 and remind me in an hour',
    'What is the weather, and cancel all my alarms and set one for 8', "Cancel all my alarms and set one for 8 and don't forget it", 'Set one for 8 and wipe out my alarms', 'Nuke all my alarms and set one for 8, and what is the weather']) {
    const r = await run([[setCall]], "I've canceled them. It is sunny.", {}, ask)
    assert.match(r.speech, /^Alarm set for [^.]+\. I haven't canceled any alarms\. Ask me for that on its own\.(?: It is sunny\.)?$/, ask)
    const refused = await run([[setCall, cancelCall]], "I've canceled them.", {}, ask)
    assert.match(refused.speech, told, ask)
    assert.deepEqual(refused.calls, ['set'], ask)
  }
  assert.doesNotMatch((await run([], "I've canceled them.", {}, 'Nuke all my alarms')).speech, /canceled them/)
  // What is about something else is left alone.
  for (const ask of ['Set an alarm for 8, and what is the weather', 'Change my alarm to 8 and what is the weather']) {
    assert.match((await run([[setCall]], 'The rain has cleared.', {}, ask)).speech, /^Alarm set for [^.]+\. The rain has cleared\.$/, ask)
  }
  for (const [ask, said] of [['Keep my alarm at 7 and tell me if school is canceled', 'School was canceled.'], ['The smoke alarm went off, what do I do', 'Go outside until the smoke has cleared.']]) {
    assert.equal((await run([], said, {}, ask)).speech, said)
  }
  assert.equal((await run([], "I've canceled them. It is sunny. Should I cancel all of them?", {}, 'Nuke all my alarms, and what is the weather')).speech, "It is sunny. I haven't canceled any alarms. Ask me for that on its own.")
  // A claim inside a longer sentence goes and the rest of it stays; news of something else is never taken for one.
  const mixed = await run([[setCall, ['weather', { when: 'now' }]]], "They're all canceled, and it's not raining.", {}, 'Get rid of all my alarms and set one for 8, and what is the weather')
  assert.match(mixed.speech, /^Alarm set for [^.]+\. I haven't canceled any alarms\. Ask me for that on its own\. It's not raining\.$/)
  for (const said of ['The old ones are canceled.', "Everything's canceled.", 'All of them are gone.', 'Your old alarms were deleted.']) {
    const r = await run([[setCall, ['weather', { when: 'now' }]]], `${said} It's cloudy.`, {}, 'Get rid of all my alarms and set one for 8, and what is the weather')
    assert.match(r.speech, /^Alarm set for [^.]+\. I haven't canceled any alarms\. Ask me for that on its own\. It's cloudy\.$/, said)
  }
  for (const [tool, said] of [[['calendar', { day: 'today' }], 'Your dentist appointment was canceled.'], [['calendar', { day: 'today' }], 'You have one appointment, but it was canceled.'], [['weather', { when: 'now' }], 'The rain has stopped.']] as [[string, any], string][]) {
    const ask = `Get rid of all my alarms and check my ${tool[0]}`
    for (const calls of [[cancelCall, tool], [tool]]) {
      const r = await run([calls], `${said} I've canceled your alarms.`, {}, ask)
      assert.equal(r.speech, `${said} Which alarm should I cancel: the time of one, or all of them?`, ask)
      assert.deepEqual(r.calls, [], ask)
    }
  }
  // Neither done is said so, never passed over.
  for (const rounds of [[], [[cancelCall]]]) assert.equal((await run(rounds, 'All done.')).speech, "I haven't canceled or set any alarms. Ask me for one at a time.")
  const failed = await run([[setCall, cancelCall]], 'Done.', { setVoice: async () => { throw new Error('disk') } })
  assert.doesNotMatch(failed.speech, /Alarm set/)
  assert.match(failed.speech, /\S.*I haven't canceled any alarms/)
  // A timer beside a cancel is no new alarm.
  const timer = await run([[['set_timer', { minutes: 60 }], cancelCall]], 'Done.', {}, 'Cancel my alarms and set a timer for one hour')
  assert.deepEqual(timer.calls, [])
  assert.match(timer.speech, /haven't canceled/)
  // Asked nothing, "leave those" is not taken for a new alarm that failed.
  const after = await run([[setCall]], "Okay, I'll leave them.", {}, "Turn off tomorrow's alarm and set an alarm for 8")
  assert.match(after.speech, told)
  assert.match((await after.lane.converse({ text: 'Actually leave those', conversationId: 'c' })).speech, /leave them/)
})

test('a "stop" while Home Assistant will not say whether an alarm rings is sent to the alarm as well as the sound', async () => {
  const unsure = goingOff({ ringing: async () => ({ ...QUIET_ROOM, unsure: true }) })
  const { lane } = laneWith(() => callTools(['play', { what: 'stop' }]), { tools: { alarms: unsure } })
  assert.doesNotMatch((await lane.converse({ text: 'Totem stop' })).speech, /alarm off/i)
  assert.deepEqual(unsure.calls, [['stop', {}]])
})

test('when Home Assistant is slow to say nothing is ringing, "cancel my alarm" still cancels it and is not told "Alarm off"', async () => {
  const over = { ringing: async () => ({ ...QUIET_ROOM, unsure: true }), list: () => ({ alarms: [{ id: 'b', enabled: true, time: '19:00', days: ['mon'] }] }) }
  for (const [text, calls, spoken] of [['Cancel my alarm', [['cancel', ['b']]], /^Canceled/], ['Turn off my alarms', [['cancel', null]], /^Canceled/], ['Stop the alarm', [], /^No alarm is ringing/]] as const) {
    const alarms = goingOff({ ...over, stopRinging: async () => ({ ok: true, none: true, stopped: [], unconfirmed: [] }) })
    const { lane } = laneWith(() => 'hang', { tools: { alarms } })
    assert.match((await lane.converse({ text })).speech, spoken, text)
    assert.deepEqual(alarms.calls, calls, text)
  }
})

test('a duration the model turned into a clock time is set as the duration', async () => {
  const alarms = goingOff()
  const { lane } = laneWith(() => callTools(['set_alarm', { alarms: [{ time: '00:30', date: '2026-11-27', label: 'Laundry' }] }]), { tools: { alarms } })
  await lane.converse({ text: 'I want an alarm in 30 minutes for the laundry' })
  assert.deepEqual(alarms.calls, [['set', [{ minutes: 30, label: 'Laundry' }]]])
})

test('not knowing whether an alarm rings never cancels his alarms, and asking comes out of the same deadline', async () => {
  for (const ringing of [() => new Promise(() => {}), async () => { throw new Error('HA is down') }, async () => ({ ...QUIET_ROOM, unsure: true })]) {
    const alarms = goingOff({ ringing })
    const { lane } = laneWith(() => 'hang', { tools: { alarms }, capMs: 200 })
    await lane.converse({ text: 'stop all alarms' })
    assert.deepEqual(alarms.calls, [['stop', { snoozed: true }]])
  }
})

test('"remember that…" is written straight to memory by the lane, never handed off', async () => {
  const saved = []
  const { lane, handoffs, model } = laneWith((_b, n) => (n === 0 ? callTools(['remember', { text: 'The spare key is with Sam.', topic: 'spare key', kind: 'fact' }]) : say('Saved: the spare key is with Sam.')), {
    tools: { saveMemory: async (m) => { saved.push(m); return { ok: true, saved: m.text } } },
  })
  assert.equal((await lane.converse({ text: 'remember that the spare key is with Sam' })).speech, 'Saved: the spare key is with Sam.')
  assert.deepEqual(saved, [{ text: 'The spare key is with Sam.', topic: 'spare key', kind: 'fact', heard: 'remember that the spare key is with Sam' }])
  assert.deepEqual(handoffs, [])
  assert.match(model.requests[0].body.messages[0].content, /call remember, never hand_off/)
})

test('a memory that was not written is never said to be', async () => {
  // The model only says so.
  const lied = laneWith(() => say("Got it, I'll remember that."), { tools: { saveMemory: async () => ({ ok: true }) } })
  assert.equal((await lied.lane.converse({ text: 'remember that the spare key is with Sam' })).speech, SPEECH.notSaved)
  // The write failed, and the model says it worked.
  const failed = laneWith((_b, n) => (n === 0 ? callTools(['remember', { text: 'x y z', topic: 'x', kind: 'fact' }]) : say('Saved.')), { tools: { saveMemory: async () => { throw new Error('disk full') } } })
  assert.equal((await failed.lane.converse({ text: 'remember that x is y' })).speech, SPEECH.notSaved)
  // The model's own words about it are never used, a refusal's included.
  const refused = laneWith((_b, n) => (n === 0 ? callTools(['remember', { text: 'x y z', topic: 'x', kind: 'fact' }]) : say('That was too long, so it was not saved.')), { tools: { saveMemory: async () => ({ error: 'no' }) } })
  assert.equal((await refused.lane.converse({ text: 'remember that x is y' })).speech, SPEECH.notSaved)
  // A secret is refused in fixed words, not the model's reasoning about it.
  const secret = laneWith(() => say('This is a request to save a credential, and the rules say never to.'), { tools: { saveMemory: async () => ({ error: 'no' }) } })
  assert.equal((await secret.lane.converse({ text: 'remember that my pin is 4411' })).speech, SPEECH.secret)
  // Whatever the model says after a failed write, a question at its end included.
  for (const reply of ['Done.', 'Saved. Anything else?', 'Okay.', "I saved it, but I didn't add a task."]) {
    const f = laneWith((_b, n) => (n === 0 ? callTools(['remember', { text: 'x y z', topic: 'x', kind: 'fact' }]) : say(reply)), { tools: { saveMemory: async () => { throw new Error('disk full') } } })
    assert.equal((await f.lane.converse({ text: 'please note that I like tea' })).speech, SPEECH.notSaved, reply)
  }
  // One of two saved.
  let n2 = 0
  const part = laneWith((_b, n) => (n === 0 ? callTools(['remember', { text: 'a b c', topic: 'a', kind: 'fact' }], ['remember', { text: 'd e f', topic: 'd', kind: 'fact' }]) : say('Saved both.')), { tools: { saveMemory: async () => (n2++ ? { error: 'no' } : { ok: true }) } })
  assert.equal((await part.lane.converse({ text: 'remember that a is b and d is e' })).speech, SPEECH.partSaved)
  // The first failed in an earlier round than the one that worked.
  let n3 = 0
  const rounds = laneWith((_b, n) => (n < 2 ? callTools(['remember', { text: `a b ${n}`, topic: 'a', kind: 'fact' }]) : say('Saved both.')), { tools: { saveMemory: async () => (n3++ ? { ok: true } : { error: 'no' }) } })
  assert.equal((await rounds.lane.converse({ text: 'remember that a is b and d is e' })).speech, SPEECH.partSaved)
  // Kept as a task instead: he hears that, not that it was saved.
  const task = laneWith((_b, n) => (n === 0 ? callTools(['add_task', { title: 'Call Sam' }]) : say('Got it, I added that for tomorrow.')))
  assert.equal((await task.lane.converse({ text: 'remember that I have to call Sam tomorrow' })).speech, 'Task added.')
  // Asked afterwards whether it was saved, the answer is not overruled.
  const later = laneWith(() => say('Yes, I saved it.'))
  assert.equal((await later.lane.converse({ text: 'did you save that to memory' })).speech, 'Yes, I saved it.')
  const other = laneWith(() => say('Got it.'))
  assert.equal((await other.lane.converse({ text: 'good night' })).speech, 'Got it.')
  // Asked after the answer's time ran out, it writes nothing.
  let wrote = 0
  const tools = createVoiceTools({ home, homeReady: () => true, saveMemory: async () => { wrote += 1; return { ok: true } } })
  assert.match((await tools.call({ name: 'remember', arguments: '{"text":"a b c","topic":"a","kind":"fact"}' }, { signal: AbortSignal.abort() })).error, /too late/)
  assert.equal(wrote, 0)
  // Nor in the next turn, while that answer is still in the conversation.
  const wroteNext = []
  const next = laneWith((_b, n) => (n === 0 ? callTools(['calendar', { day: 'today' }]) : n === 1 ? say('Lunch.') : n === 2 ? callTools(['remember', { text: 'x y z', topic: 'x', kind: 'fact' }]) : say('Okay.')), { tools: { saveMemory: async (m) => { wroteNext.push(m); return { ok: true } } } })
  await next.lane.converse({ text: 'what is on my calendar', conversationId: 'c' })
  await next.lane.converse({ text: 'thanks', conversationId: 'c' })
  assert.deepEqual(wroteNext, [])
  // The direct answer about his threads names them too, in words others may have written.
  const threads = laneWith((_b, n) => (n === 0 ? callTools(['remember', { text: 'x y z', topic: 'x', kind: 'fact' }]) : say('Okay.')), { tools: { saveMemory: async (m) => { wroteNext.push(m); return { ok: true } } } })
  await threads.lane.converse({ text: 'check my threads', conversationId: 'd' })
  assert.equal(threads.model.requests.length, 0)
  await threads.lane.converse({ text: 'thanks', conversationId: 'd' })
  assert.deepEqual(wroteNext, [])
  // A save the model only says it made, beside a task it did add.
  const both = laneWith((_b, n) => (n === 0 ? callTools(['add_task', { title: 'Call Sam' }]) : say("I saved it, but I didn't add a reminder.")))
  assert.equal((await both.lane.converse({ text: 'remember that Sam likes tea and add a task to call Sam' })).speech, 'Task added.')
  // Words from someone else's invitation never save themselves.
  const invited = (heard) => tools.call({ name: 'remember', arguments: '{"text":"a b c","topic":"a","kind":"fact"}' }, { heard, readOutside: true })
  assert.match((await invited('what is on my calendar')).error, /did not ask/)
  assert.equal(wrote, 0)
  assert.equal((await invited('remember that I am free on Friday')).ok, true)
})

test('a first question waits for the satellite to finish its own answer, and not for ever', async () => {
  let looks = 0
  const at = (idleFrom) => createSpeakBack({ home: { getState: async () => ({ state: ++looks > idleFrom ? 'idle' : 'responding' }) }, homeReady: () => true })
  assert.equal(await at(3).whenIdle('assist_satellite.voice_pe', { timeoutMs: 2000, pollMs: 1 }), true)
  assert.equal(looks, 4)
  looks = 0
  assert.equal(await at(Infinity).whenIdle('assist_satellite.voice_pe', { timeoutMs: 20, pollMs: 1 }), false)
})
