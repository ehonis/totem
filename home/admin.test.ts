// Run with: node --test home/admin.test.ts
// Home Assistant's admin (home/admin.ts, docs/home.md § Admin) against
// home/testing/fake-ha.ts: pairing, config flows, areas and names, the voice
// pipelines, updates and backups; and the routes' own fail-shut check.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHomeClient } from './client.ts'
import { createHomeAdmin } from './admin.ts'
import { createHomeAdminHttpHandler } from './admin-http.ts'
import { HOME_MCP_TOOL_NAMES } from './mcp.ts'
import { adminHome, fakeError, startFakeHa, waitFor } from './testing/fake-ha.ts'
import { readFileSync } from 'node:fs'

let fake
before(async () => { fake = await startFakeHa({ home: adminHome() }) })
after(async () => { await fake.close() })

function adminFor({ at = () => new Date() } = {}) {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  const audits = []
  const admin = createHomeAdmin({ client, audit: (entry, ctx) => audits.push({ ...entry, ctx }), now: at })
  return { client, admin, audits }
}
const ctx = { actor: 'owner', channel: 'web', auth: 'session' }

test('the registry view leaves out location, services, and config or diagnostic entities', async () => {
  const { client, admin } = adminFor()
  try {
    const reg = await admin.registry()
    const ids = reg.entities.map((e) => e.id)
    assert.ok(ids.includes('light.bedroom_lamp'))
    for (const hidden of ['device_tracker.owner_phone', 'sensor.owner_phone_battery', 'sensor.voice_pe_wifi_signal', 'update.voice_pe_firmware']) assert.ok(!ids.includes(hidden), hidden)
    assert.ok(!reg.devices.some((d) => d.id === 'dev_phone'), 'a phone (mobile_app) is location')
    assert.ok(!reg.devices.some((d) => d.id === 'dev_ma'), 'a service is not a device to place')
    const lamp = reg.devices.find((d) => d.id === 'dev_hue_lamp')
    assert.deepEqual([lamp.name, lamp.areaId, lamp.integration, lamp.entityIds], ['Hue lamp', 'bedroom', 'zha', ['light.bedroom_lamp']])
    assert.doesNotMatch(JSON.stringify(reg), /latitude|owner_phone/)
  } finally { client.close() }
})

test('Zigbee: permit join counts down, a paired device shows up, and is named and placed there', async () => {
  let t = Date.parse('2026-11-27T12:00:00Z')
  const { client, admin, audits } = adminFor({ at: () => new Date(t) })
  try {
    await assert.rejects(admin.permitJoin({ duration: 999 }, ctx), { status: 400 })
    const opened = await admin.permitJoin({ duration: 120 }, ctx)
    assert.equal(opened.until, '2026-11-27T12:02:00.000Z')
    assert.equal(opened.secondsLeft, 120)
    assert.deepEqual(fake.permitted, [120])
    // HA's zha.permit service over REST: HA has no zha/permit command.
    assert.ok(fake.calls.some((c) => c.domain === 'zha' && c.service === 'permit' && c.data.duration === 120))
    assert.ok(!fake.commands.some((c) => /^zha\//.test(c.type)))
    // A device another integration adds while the window is open is not a paired one.
    fake.devices.push({ id: 'dev_not_zigbee', name: 'Cast speaker', config_entries: ['entry_esphome'], primary_config_entry: 'entry_esphome', name_by_user: null, labels: [] })
    fake.fireEvent('device_registry_updated', { action: 'create', device_id: 'dev_not_zigbee' })
    fake.joinDevice({ id: 'dev_new_bulb', name: 'TRADFRI bulb', manufacturer: 'IKEA', model: 'LED2201G8' })
    const joined = await waitFor(async () => { const z = await admin.zigbee(); return z.joined.length && z })
    assert.equal(joined.available, true)
    assert.deepEqual(joined.joined.map((d) => [d.id, d.name, d.integration]), [['dev_new_bulb', 'TRADFRI bulb', 'zha']])
    fake.joinDevice({ id: 'dev_second', name: 'Motion sensor' })
    await waitFor(async () => (await admin.zigbee()).joined.length === 2)
    // Named and placed: dealt with, so it leaves "just joined".
    await admin.updateDevice('dev_new_bulb', { name: 'Reading lamp', areaId: 'bedroom' }, ctx)
    const device = fake.devices.find((d) => d.id === 'dev_new_bulb')
    assert.deepEqual([device.name_by_user, device.area_id], ['Reading lamp', 'bedroom'])
    assert.deepEqual((await admin.zigbee()).joined.map((d) => d.id), ['dev_second'])
    t += 125_000
    const later = await admin.zigbee()
    assert.deepEqual([later.until, later.secondsLeft], [null, 0], 'closed once the time is up')
    assert.deepEqual(later.joined.map((d) => d.id), ['dev_second'], 'what joined stays a while to be named')
    // A new window: what joined before keeps its own five minutes (pairing several in a row).
    await admin.permitJoin({ duration: 60 }, ctx)
    assert.deepEqual((await admin.zigbee()).joined.map((d) => d.id), ['dev_second'], 'kept across a new window')
    fake.joinDevice({ id: 'dev_third', name: 'Plug' })
    await waitFor(async () => (await admin.zigbee()).joined.length === 2)
    t = Date.parse('2026-11-27T12:07:01Z') // dev_second's five minutes (from 12:02) are up
    assert.deepEqual((await admin.zigbee()).joined.map((d) => d.id), ['dev_third'])
    t = Date.parse('2026-11-27T12:08:06Z') // and dev_third's (from 12:03:05)
    assert.deepEqual((await admin.zigbee()).joined, [], 'forgotten five minutes after its window closed')
    await admin.permitJoin({ duration: 60 }, ctx)
    fake.joinDevice({ id: 'dev_fourth', name: 'Remote' })
    await waitFor(async () => (await admin.zigbee()).joined.length === 1)
    await admin.permitJoin({ duration: 0 }, ctx)
    assert.deepEqual((await admin.zigbee()).joined.map((d) => d.id), ['dev_fourth'], 'Stop keeps what joined')
    assert.deepEqual(fake.permitted, [120, 60, 60, 0])
    assert.deepEqual(audits.map((a) => a.action), ['home.admin.zigbee.permit', 'home.admin.device.update', 'home.admin.zigbee.permit', 'home.admin.zigbee.permit', 'home.admin.zigbee.stop'])
    assert.equal(audits[0].ctx.auth, 'session')
    // ZHA there but not running: said so, and no pairing.
    fake.entries.find((e) => e.domain === 'zha').state = 'setup_error'
    await assert.rejects(admin.permitJoin({}, ctx), { status: 409, code: 'no_zha', message: /not running \(setup error\)/ })
    assert.deepEqual(await admin.zigbee().then((z) => [z.available, z.zha, z.zhaDetail]), [false, 'not_loaded', 'setup error'])
    const zha = fake.entries.splice(fake.entries.findIndex((e) => e.domain === 'zha'), 1)[0]
    assert.equal((await admin.zigbee()).zha, 'missing')
    fake.entries.push(zha)
  } finally {
    fake.entries.find((e) => e.domain === 'zha').state = 'loaded'
    client.close()
  }
})

test('integrations: the list names brands’ integrations; a flow runs from its form to its entry', async () => {
  const { client, admin, audits } = adminFor()
  try {
    const { available, configured } = await admin.integrations()
    assert.deepEqual(available.map((a) => [a.domain, a.name]), [
      ['met', 'Meteorologisk institutt (Met.no)'], ['hue', 'Philips Hue'], ['spotify', 'Spotify'], ['zha', 'Zigbee Home Automation'],
    ])
    assert.ok(configured.some((c) => c.domain === 'zha' && c.name === 'Zigbee Home Automation'))
    assert.ok(!configured.some((c) => c.domain === 'mobile_app' || c.domain === 'backup'), 'no location, no system entries')

    const first = await admin.startFlow({ handler: 'met' }, ctx)
    assert.equal(first.step.type, 'form')
    assert.equal(first.step.stepId, 'user')
    assert.equal(first.integration, 'Meteorologisk institutt (Met.no)')
    assert.equal(first.strings['component.met.config.step.user.data.elevation'], 'Elevation')
    assert.equal(first.strings['component.homeassistant.config.abort.missing_credentials'], 'The integration requires application credentials.')
    assert.equal((await admin.getFlow(first.step.flowId)).step.stepId, 'user', 'a flow can be read again (after external, progress)')
    const done = await admin.stepFlow(first.step.flowId, { input: { location: { latitude: 52, longitude: 4 }, elevation: 5 } }, ctx)
    assert.equal(done.step.type, 'create_entry')
    assert.deepEqual(done.step.entry, { id: 'entry_met', title: 'Met.no' })
    // The audit names the fields, never their values.
    const stepAudit = audits.find((a) => a.action === 'home.admin.flow.step')
    assert.deepEqual(stepAudit.detail.fields, ['location', 'elevation'])
    assert.doesNotMatch(JSON.stringify(audits), /52|"elevation":5/)

    await assert.rejects(admin.startFlow({ handler: 'not_there' }, ctx), { status: 404 })
    await assert.rejects(admin.startFlow({ handler: '../x' }, ctx), { status: 400 })
    await assert.rejects(admin.getFlow('../../states'), { status: 400 })
    await assert.rejects(admin.stepFlow('x', { input: 'nope' }, ctx), { status: 400 })

    const again = await admin.startFlow({ handler: 'met' }, ctx)
    assert.deepEqual(await admin.abortFlow(again.step.flowId, ctx), { ok: true })
    assert.ok(!fake.flows.has(again.step.flowId))
  } finally { client.close() }
})

test('a flow’s external, progress, menu and abort steps pass through as the clients read them', async () => {
  const { client, admin } = adminFor()
  try {
    fake.onFlow('spotify', ({ n }) => [
      { type: 'menu', step_id: 'user', menu_options: ['oauth', 'manual'], description_placeholders: null },
      { type: 'external', step_id: 'auth', url: 'https://accounts.example.com/authorize?client_id=example-client-id', description_placeholders: null },
      { type: 'progress', step_id: 'wait', progress_action: 'wait_for_token', description_placeholders: null },
      { type: 'abort', reason: 'missing_credentials', translation_domain: 'homeassistant', description_placeholders: null },
    ][n])
    const menu = await admin.startFlow({ handler: 'spotify' }, ctx)
    assert.deepEqual(menu.step.menuOptions, ['oauth', 'manual'])
    const ext = await admin.stepFlow(menu.step.flowId, { input: { next_step_id: 'oauth' } }, ctx)
    assert.equal(ext.step.url, 'https://accounts.example.com/authorize?client_id=example-client-id')
    const prog = await admin.stepFlow(menu.step.flowId, { input: {} }, ctx)
    assert.equal(prog.step.progressAction, 'wait_for_token')
    const end = await admin.stepFlow(menu.step.flowId, { input: {} }, ctx)
    assert.deepEqual([end.step.type, end.step.reason, end.step.translationDomain], ['abort', 'missing_credentials', 'homeassistant'])
    // A URL that is not http(s) is never handed to a client to open.
    fake.onFlow('hue', () => ({ type: 'external', step_id: 'auth', url: 'javascript:alert(1)' }))
    assert.equal((await admin.startFlow({ handler: 'hue' }, ctx)).step.url, null)
  } finally { client.close() }
})

test('areas: create, rename, delete only when empty; entities renamed and placed', async () => {
  const { client, admin, audits } = adminFor()
  try {
    const { area } = await admin.createArea({ name: '  Study  ' }, ctx)
    assert.deepEqual(area, { id: 'study', name: 'Study' })
    await assert.rejects(admin.createArea({ name: 'Study' }, ctx), { status: 400 })
    await assert.rejects(admin.createArea({ name: '   ' }, ctx), { status: 400 })
    await admin.renameArea('study', { name: 'Office' }, ctx)
    assert.equal(fake.areas.find((a) => a.area_id === 'study').name, 'Office')

    const moved = await admin.updateEntity('light.desk_lamp', { name: 'Desk', areaId: 'study' }, ctx)
    assert.equal(moved.entities.find((e) => e.id === 'light.desk_lamp').name, 'Desk')
    assert.equal(fake.entityRegistry.get('light.desk_lamp').area_id, 'study')
    await assert.rejects(admin.deleteArea('study', ctx), { status: 409, code: 'not_empty' })
    await admin.updateEntity('light.desk_lamp', { name: '', areaId: 'bedroom' }, ctx)
    assert.equal(fake.entityRegistry.get('light.desk_lamp').name, null, 'an empty name puts HA’s own back')
    await admin.deleteArea('study', ctx)
    assert.ok(!fake.areas.some((a) => a.area_id === 'study'))
    await assert.rejects(admin.deleteArea('study', ctx), { status: 404 })

    await assert.rejects(admin.updateEntity('device_tracker.owner_phone', { name: 'x' }, ctx), { status: 404 }, 'location is never edited here')
    await assert.rejects(admin.updateEntity('light.desk_lamp', { areaId: 'nowhere' }, ctx), { status: 400 })
    await assert.rejects(admin.updateEntity('light.desk_lamp', {}, ctx), { status: 400 })
    await assert.rejects(admin.updateDevice('dev_phone', { name: 'x' }, ctx), { status: 404 })
    assert.deepEqual(audits.map((a) => a.action), ['home.admin.area.create', 'home.admin.area.rename', 'home.admin.entity.update', 'home.admin.entity.update', 'home.admin.area.delete'])
  } finally { client.close() }
})

test('voice: a pipeline’s voice and engines change; its name never does', async () => {
  const { client, admin } = adminFor()
  try {
    const v = await admin.voice()
    assert.deepEqual(v.pipelines.map((p) => p.name), ['Totem', 'Local only'])
    assert.deepEqual(v.tts.map((p) => p.id), ['tts.piper'])
    assert.deepEqual((await admin.voices({ engine: 'tts.piper', language: 'en_US' })).voices.map((x) => x.id), ['en_US-lessac-medium', 'en_US-amy-medium', 'en_GB-alan-medium'])
    await admin.updatePipeline('pl_totem', { ttsVoice: 'en_US-amy-medium', preferLocalIntents: false }, ctx)
    const saved = fake.pipelines.find((p) => p.id === 'pl_totem')
    assert.deepEqual([saved.name, saved.tts_voice, saved.prefer_local_intents, saved.stt_engine, saved.conversation_engine], ['Totem', 'en_US-amy-medium', false, 'stt.whisper', 'conversation.totem'])
    await admin.updatePipeline('pl_local', { sttEngine: 'stt.whisper', confirm: true }, ctx)
    assert.equal(fake.pipelines.find((p) => p.id === 'pl_local').stt_engine, 'stt.whisper')
    await assert.rejects(admin.updatePipeline('pl_totem', { name: 'Renamed' }, ctx), /keeps its name/)
    await assert.rejects(admin.updatePipeline('pl_totem', { ttsEngine: 'tts.elsewhere' }, ctx), { status: 400 })
    await assert.rejects(admin.updatePipeline('pl_totem', { conversationEngine: null }, ctx), { status: 400 })
    await assert.rejects(admin.updatePipeline('pl_totem', { wakeWordEntity: 'x' }, ctx), { status: 400 })
    await assert.rejects(admin.updatePipeline('nope', { preferLocalIntents: true }, ctx), { status: 404 })
    assert.equal(fake.pipelines.find((p) => p.id === 'pl_totem').name, 'Totem')
  } finally { client.close() }
})

test('updates and backups: versions, what can update, the last backup, and back up now', async () => {
  const { client, admin, audits } = adminFor()
  try {
    const before = await admin.system()
    const kinds = Object.fromEntries(before.components.map((c) => [c.kind, c]))
    assert.equal(kinds.ha.version, fake.version)
    assert.equal(kinds.music_assistant.version, '2.6.0')
    assert.deepEqual([kinds.satellite.name, kinds.satellite.version, kinds.satellite.latest, kinds.satellite.updateAvailable], ['Voice PE', '25.10.0', '25.11.0', true])
    assert.deepEqual(before.updates.map((u) => u.title), ['Example integration'], 'the satellite’s update is on its own row, not twice')
    assert.equal(before.backup.last, null)

    const first = await admin.backupNow(ctx)
    assert.equal(first.automatic, false)
    const after = await admin.system()
    assert.equal(after.backup.count, 1)
    assert.equal(after.backup.last.size, 51200)
    assert.ok(after.backup.last.at)

    fake.backupConfig = { create_backup: { agent_ids: ['backup.local', 'cloud.example'] } }
    assert.equal((await admin.backupNow(ctx)).automatic, true, 'the owner’s automatic settings when HA has them')
    assert.equal(fake.backups.at(-1).name, 'Automatic backup')
    assert.deepEqual(audits.map((a) => a.action), ['home.admin.backup', 'home.admin.backup'])
  } finally { client.close() }
})

test('the routes: reads pass, a write the approval table does not gate is refused, 404 while not set up', async () => {
  const { client, admin } = adminFor()
  let configured = true
  const handler = createHomeAdminHttpHandler({ admin, configured: () => configured })
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    if (!(await handler(req, res, url, url.pathname))) { res.writeHead(418); res.end() }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  try {
    assert.equal((await fetch(`${base}/api/home/admin/system`)).status, 200)
    assert.equal((await fetch(`${base}/api/home/other`)).status, 418, 'not this handler’s')
    const ungated = await fetch(`${base}/api/home/admin/registry`, { method: 'POST', body: '{}' })
    assert.equal(ungated.status, 403)
    assert.equal((await ungated.json() as any).error.code, 'APPROVAL_ROUTE_MISSING')
    assert.equal((await fetch(`${base}/api/home/admin/flows/x`, { method: 'DELETE' })).status, 403)
    const created = await fetch(`${base}/api/home/admin/areas`, { method: 'POST', body: JSON.stringify({ name: 'Hall' }) })
    assert.equal(created.status, 200)
    assert.equal((await fetch(`${base}/api/home/admin/areas`, { method: 'POST', body: '[1]' })).status, 400)
    assert.equal((await fetch(`${base}/api/home/admin/voice/voices?engine=tts.piper&language=en_US`)).status, 200)
    configured = false
    assert.equal((await fetch(`${base}/api/home/admin/system`)).status, 404)
  } finally {
    server.close()
    client.close()
  }
})

test('agents get no admin: no Home tool reaches it (design invariant 6)', () => {
  for (const name of HOME_MCP_TOOL_NAMES) assert.doesNotMatch(name, /permit|flow|area|pipeline|backup|registry|integration/, name)
  for (const file of ['home/mcp.ts', 'home/voice/tools.ts', 'mcp-gateway.ts']) {
    assert.doesNotMatch(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /admin\.(?:ts|mjs)|\/api\/home\/admin/, file)
  }
})

test('the fake answers only WebSocket commands HA 2026.11 has, and the admin sends only those', () => {
  const real = new Set(JSON.parse(readFileSync(new URL('./testing/ha-ws-commands.json', import.meta.url), 'utf8')).commands)
  const fakeSource = readFileSync(new URL('./testing/fake-ha.ts', import.meta.url), 'utf8')
  const answered = [
    ...[...fakeSource.matchAll(/^\s*'([a-z0-9_/]+)': (?:\(|async)/gm)].map((m) => m[1]),
    ...[...fakeSource.matchAll(/msg\.type === '([a-z0-9_/]+)'/g)].map((m) => m[1]),
  ]
  assert.ok(answered.length > 20, answered.join(','))
  for (const type of answered) assert.ok(real.has(type), `fake-ha answers ${type}, which HA 2026.11 does not have`)
  const sent = [...readFileSync(new URL('./admin.ts', import.meta.url), 'utf8').matchAll(/(?:client\.command|areaCommand)\('([a-z0-9_/]+)'/g)].map((m) => m[1])
  assert.ok(sent.length > 10)
  for (const type of sent) assert.ok(real.has(type), `home/admin.ts sends ${type}, which HA 2026.11 does not have`)
  assert.ok(!real.has('zha/permit'))
})

test('the voice fallback’s two pipelines are protected; other engine changes on them are confirmed', async () => {
  const { client, admin } = adminFor()
  const saved = JSON.parse(JSON.stringify(fake.pipelines))
  try {
    const roles = Object.fromEntries((await admin.voice()).pipelines.map((p) => [p.name, p.role]))
    assert.deepEqual(roles, { Totem: 'main', 'Local only': 'local' })
    await assert.rejects(admin.updatePipeline('pl_totem', { sttEngine: null }, ctx), { status: 400, code: 'protected' })
    await assert.rejects(admin.updatePipeline('pl_local', { sttEngine: null, confirm: true }, ctx), { status: 400, code: 'protected' })
    await assert.rejects(admin.updatePipeline('pl_local', { conversationEngine: 'conversation.totem', confirm: true }, ctx), { status: 400, code: 'protected' })
    await assert.rejects(admin.updatePipeline('pl_totem', { ttsLanguage: 'xx_YY' }, ctx), { status: 400, code: 'unknown_language' })
    // An engine change asks first, naming the other pipeline; the voice alone does not.
    await assert.rejects(admin.updatePipeline('pl_totem', { sttEngine: 'stt.speech_to_phrase' }, ctx), { status: 409, code: 'confirm_fallback', message: /Local only/ })
    assert.equal(fake.pipelines.find((p) => p.id === 'pl_totem').stt_engine, 'stt.whisper')
    await admin.updatePipeline('pl_totem', { sttEngine: 'stt.speech_to_phrase', confirm: true }, ctx)
    assert.equal(fake.pipelines.find((p) => p.id === 'pl_totem').stt_engine, 'stt.speech_to_phrase')
    await admin.updatePipeline('pl_local', { ttsVoice: 'en_US-amy-medium' }, ctx)
    assert.equal(fake.pipelines.find((p) => p.id === 'pl_local').tts_voice, 'en_US-amy-medium')
    // Another pipeline (not one of the two) changes engines without asking.
    fake.pipelines.push({ ...saved[1], id: 'pl_other', name: 'Kitchen' })
    await admin.updatePipeline('pl_other', { sttEngine: null, conversationEngine: 'conversation.totem' }, ctx)
    assert.equal(fake.pipelines.find((p) => p.id === 'pl_other').stt_engine, null)
  } finally {
    fake.pipelines.splice(0, fake.pipelines.length, ...saved)
    client.close()
  }
})

test('an area counts what HA has in it, hidden things too, so Delete is never a dead end', async () => {
  const { client, admin } = adminFor()
  try {
    await admin.createArea({ name: 'Garage' }, ctx)
    // A diagnostic sensor (hidden from these screens) in the area.
    fake.entityRegistry.get('sensor.voice_pe_wifi_signal').area_id = 'garage'
    const area = (await admin.registry()).areas.find((a) => a.id === 'garage')
    assert.deepEqual([area.count, area.hidden], [1, 1])
    await assert.rejects(admin.deleteArea('garage', ctx), { status: 409, code: 'not_empty' })
    fake.entityRegistry.get('sensor.voice_pe_wifi_signal').area_id = null
    assert.deepEqual((await admin.registry()).areas.find((a) => a.id === 'garage').count, 0)
    await admin.deleteArea('garage', ctx)
  } finally { client.close() }
})

test('flows HA found itself are listed to continue; a serial-port field gets the ports HA sees', async () => {
  const { client, admin } = adminFor()
  try {
    fake.discovered = [
      { flow_id: '01DISCOVERED', handler: 'zha', step_id: 'confirm', context: { source: 'usb', title_placeholders: { name: 'SkyConnect' } } },
      { flow_id: '01PHONE', handler: 'mobile_app', step_id: 'confirm', context: { source: 'zeroconf' } },
      // Not discoveries: a sign-in gone stale marks its integration; an import is not shown.
      { flow_id: '01REAUTH', handler: 'zha', step_id: 'reauth_confirm', context: { source: 'reauth', entry_id: 'entry_zha' } },
      { flow_id: '01IMPORT', handler: 'met', step_id: 'user', context: { source: 'import' } },
    ]
    const { discovered, configured } = await admin.integrations()
    assert.equal(configured.find((c) => c.id === 'entry_zha').needsReauth, true)
    assert.equal(configured.find((c) => c.id === 'entry_esphome').needsReauth, false)
    assert.deepEqual(discovered, [{ flowId: '01DISCOVERED', domain: 'zha', name: 'Zigbee Home Automation', title: 'SkyConnect', source: 'usb' }])
    fake.serialPorts = [
      { device: '/dev/serial/by-id/usb-Nabu_Casa_SkyConnect-if00', manufacturer: 'Nabu Casa', description: 'SkyConnect v1.0', present: true },
      { device: '/dev/ttyS0', manufacturer: null, description: 'n/a', present: true },
      { device: '/dev/gone', present: false },
    ]
    fake.onFlow('zha', () => ({ type: 'form', step_id: 'choose_serial_port', data_schema: [{ selector: { serial_port: {} }, name: 'path', required: true }], errors: null }))
    const step = (await admin.startFlow({ handler: 'zha' }, ctx)).step
    assert.deepEqual(step.choices.path, [
      { value: '/dev/serial/by-id/usb-Nabu_Casa_SkyConnect-if00', label: 'Nabu Casa SkyConnect v1.0' },
      { value: '/dev/ttyS0', label: '/dev/ttyS0' },
    ])
    await admin.abortFlow(step.flowId, ctx)
  } finally {
    fake.discovered = []
    fake.serialPorts = []
    client.close()
  }
})

test('round 2: HA’s real refusals land on their fields; duration is a number; languages checked; backup outcome', async () => {
  let t = Date.parse('2026-11-27T12:00:00Z')
  const { client, admin } = adminFor({ at: () => new Date(t) })
  const saved = JSON.parse(JSON.stringify(fake.pipelines))
  try {
    // Met.no refuses as HA 2026.11.3 does: a base error naming a path, and a field error.
    const flow = await admin.startFlow({ handler: 'met' }, ctx)
    await assert.rejects(admin.stepFlow(flow.step.flowId, { input: { location: { latitude: 200, longitude: 4 }, elevation: 5 } }, ctx), (e: any) => {
      assert.equal(e.status, 400)
      assert.equal(e.code, 'invalid_input')
      assert.deepEqual(e.details, { errors: { base: ["invalid latitude at 'location.latitude'"] } })
      assert.equal(e.message, "Home Assistant didn't accept that: invalid latitude at 'location.latitude'")
      return true
    })
    await assert.rejects(admin.stepFlow(flow.step.flowId, { input: { location: { latitude: 52, longitude: 4 }, elevation: 'high' } }, ctx), { code: 'invalid_input', details: { errors: { elevation: ['expected float'] } } })
    assert.equal((await admin.stepFlow(flow.step.flowId, { input: { location: { latitude: 52, longitude: 4 }, elevation: 5 } }, ctx)).step.type, 'create_entry', 'the flow is still there after a refusal')

    await assert.rejects(admin.permitJoin({ duration: '60' }, ctx), { status: 400 })

    await assert.rejects(admin.updatePipeline('pl_local', { sttLanguage: 'fr' }, ctx), { code: 'unknown_language' })
    await assert.rejects(admin.updatePipeline('pl_local', { conversationLanguage: 'fr' }, ctx), { code: 'unknown_language' })
    // Local only's agent is checked only when the change touches it.
    fake.pipelines.find((p) => p.id === 'pl_local').conversation_engine = 'conversation.totem'
    await admin.updatePipeline('pl_local', { ttsVoice: 'en_US-amy-medium' }, ctx)

    fake.backups.push({ backup_id: 'bx', date: new Date().toISOString(), name: 'x', agents: { 'backup.local': { size: 1 } }, failed_agent_ids: [] })
    fake.onCommand('backup/info', () => ({ backups: fake.backups, state: 'idle', last_action_event: { manager_state: 'create_backup', state: 'failed', reason: 'upload_failed' } }))
    assert.deepEqual((await admin.system()).backup.lastEvent, { state: 'failed', reason: 'upload_failed' })
  } finally {
    fake.offCommand('backup/info')
    fake.pipelines.splice(0, fake.pipelines.length, ...saved)
    client.close()
  }
})

test('the fake refuses a WebSocket command HA lacks, scripted or not', async () => {
  const { client } = adminFor()
  try {
    fake.onCommand('zha/permit', () => null)
    await assert.rejects(client.command('zha/permit', { duration: 60 }), /Unknown command/)
  } finally {
    fake.offCommand('zha/permit')
    client.close()
  }
})

test('custom (HACS) integrations with a config flow can be added; custom helpers cannot', async () => {
  const { client, admin } = adminFor()
  const before = fake.descriptions.custom
  try {
    fake.descriptions.custom = { integration: {
      totem_probe: { name: 'Totem Probe', config_flow: true, integration_type: 'hub' },
      probe_helper: { name: 'Probe helper', config_flow: true, integration_type: 'helper' },
      probe_yaml: { name: 'Probe YAML', config_flow: false },
    } }
    fake.onFlow('totem_probe', ({ n }) => n === 0 ? { type: 'form', step_id: 'user', data_schema: [{ type: 'string', name: 'name', required: true }], errors: {} } : { type: 'create_entry', title: 'x', result: { entry_id: 'entry_probe', domain: 'totem_probe', title: 'x' } })
    const fresh = createHomeAdmin({ client })
    const { available } = await fresh.integrations()
    assert.ok(available.some((a) => a.domain === 'totem_probe' && a.name === 'Totem Probe'))
    assert.ok(!available.some((a) => a.domain === 'probe_helper' || a.domain === 'probe_yaml'))
    const step = await fresh.startFlow({ handler: 'totem_probe' }, ctx)
    assert.equal(step.step.stepId, 'user')
    await fresh.abortFlow(step.step.flowId, ctx)
    await assert.rejects(fresh.startFlow({ handler: 'probe_helper' }, ctx), { status: 404 })
  } finally {
    fake.descriptions.custom = before
    client.close()
  }
})

test('an engine change takes the engine’s spelling of the same language, and refuses one it lacks, naming it', async () => {
  const { client, admin } = adminFor()
  const saved = JSON.parse(JSON.stringify(fake.pipelines))
  try {
    fake.onCommand('stt/engine/list', () => ({ providers: [{ engine_id: 'stt.whisper', supported_languages: ['en'] }, { engine_id: 'stt.cloud', supported_languages: ['en-US', 'de-DE'] }, { engine_id: 'stt.german', supported_languages: ['de-DE'] }] }))
    fake.pipelines.push({ ...saved[1], id: 'pl_kitchen', name: 'Kitchen', stt_engine: 'stt.whisper', stt_language: 'en' })
    await admin.updatePipeline('pl_kitchen', { sttEngine: 'stt.cloud' }, ctx)
    assert.deepEqual(['stt_engine', 'stt_language'].map((k) => fake.pipelines.find((p) => p.id === 'pl_kitchen')[k]), ['stt.cloud', 'en-US'])
    await assert.rejects(admin.updatePipeline('pl_kitchen', { sttEngine: 'stt.german' }, ctx), { code: 'unknown_language', message: /stt\.german|german/i })
  } finally {
    fake.offCommand('stt/engine/list')
    fake.pipelines.splice(0, fake.pipelines.length, ...saved)
    client.close()
  }
})

test('a registry write HA refuses as invalid is a 400 invalid_input in HA’s words, not a 502', async () => {
  const { client, admin } = adminFor()
  const handler = createHomeAdminHttpHandler({ admin, configured: () => true })
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    if (!(await handler(req, res, url, url.pathname))) { res.writeHead(418); res.end() }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  // HA 2026.11's answer to an area on an entity that takes its device's name (seen on a real HA).
  const refusal = 'An entity without a name of its own cannot have an area of its own, set the area on its device instead'
  fake.onCommand('config/entity_registry/update', () => { throw fakeError('invalid_info', refusal) })
  fake.onCommand('config/device_registry/update', () => { throw fakeError('invalid_format', "extra keys not allowed @ data['x']") })
  try {
    const r = await fetch(`${base}/api/home/admin/entities/light.desk_lamp`, { method: 'POST', body: JSON.stringify({ areaId: 'bedroom' }) })
    assert.equal(r.status, 400)
    const { error } = await r.json() as any
    assert.equal(error.code, 'invalid_input')
    assert.match(error.message, /cannot have an area of its own/)
    await assert.rejects(admin.updateDevice('dev_hue_lamp', { name: 'Lamp' }, ctx), { status: 400, code: 'invalid_input' })
    // An area name taken stays a 400 too, now with the same code.
    await admin.createArea({ name: 'Porch' }, ctx)
    await assert.rejects(admin.createArea({ name: 'Porch' }, ctx), { status: 400, code: 'invalid_input' })
    await admin.deleteArea('porch', ctx)
    // A connection failure is still HA's fault, not the request's.
    fake.onCommand('config/entity_registry/update', () => { throw fakeError('unknown_error', 'boom') })
    await assert.rejects(admin.updateEntity('light.desk_lamp', { name: 'x' }, ctx), { status: 502 })
  } finally {
    fake.offCommand('config/entity_registry/update')
    fake.offCommand('config/device_registry/update')
    server.close()
    client.close()
  }
})
