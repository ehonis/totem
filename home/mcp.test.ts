// Run with: node --test home/mcp.test.ts
// totem_home_* (home__* in the gateway): the metadata /mcp's boot check needs,
// no admin tool, and each handler against home/testing/fake-ha.ts.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeClient } from './client.ts'
import { createHomeService } from './service.ts'
import { createHomeMcpTools, HOME_MCP_TOOL_DEFINITIONS } from './mcp.ts'
import { startFakeHa, waitFor } from './testing/fake-ha.ts'

let fake
let service
let tools
before(async () => {
  fake = await startFakeHa()
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  service = createHomeService({ client })
  tools = createHomeMcpTools({ service })
})
after(async () => {
  await service.stop()
  await fake.close()
})

test('the ten tools, each fully described, and no admin tool', () => {
  assert.deepEqual(HOME_MCP_TOOL_DEFINITIONS.map((d) => d.name), [
    'totem_home_get_state', 'totem_home_list_entities', 'totem_home_call_service', 'totem_home_brown_noise',
    'totem_home_list_automations', 'totem_home_upsert_automation', 'totem_home_set_automation_enabled',
    'totem_home_list_alarms', 'totem_home_set_alarm', 'totem_home_delete_alarm',
  ])
  for (const d of HOME_MCP_TOOL_DEFINITIONS) {
    assert.ok(d.title && d.description && d.inputSchema?.type === 'object', d.name)
    for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) assert.equal(typeof d.annotations[hint], 'boolean', `${d.name} ${hint}`)
    assert.ok(!(d.annotations.readOnlyHint && d.annotations.destructiveHint), d.name)
    assert.ok(d.outputSchema.required.includes('fetchedAt'), d.name)
    assert.equal(typeof tools[d.name], 'function', d.name)
    assert.doesNotMatch(d.name, /pair|permit|integration|config_entr|area|admin|restart/, d.name)
  }
  assert.equal(Object.keys(tools).length, HOME_MCP_TOOL_DEFINITIONS.length)
})

test('reads: get_state and list_entities', async () => {
  const one = await tools.totem_home_get_state({ entityId: 'light.desk_lamp' })
  assert.equal(one.entity.state, 'on')
  assert.ok(one.fetchedAt)
  assert.equal((await tools.totem_home_get_state({ entityId: 'light.nope' })).entity, null)
  const lights = await tools.totem_home_list_entities({ domain: 'light' })
  assert.equal(lights.count, 3)
  assert.ok(lights.areas.length >= 2)
})

test('call_service: controls a device, refuses what the allowlist does not hold', async () => {
  const out = await tools.totem_home_call_service({ domain: 'light', service: 'turn_on', target: { entity_id: 'light.kitchen' }, data: { brightness: 50 } })
  assert.equal(out.ok, true)
  assert.equal(out.changed[0].state, 'on')
  await assert.rejects(tools.totem_home_call_service({ domain: 'homeassistant', service: 'restart' }), /not allowed/)
  await assert.rejects(tools.totem_home_call_service({ domain: 'shell_command', service: 'whatever' }), /not allowed/)
  await tools.totem_home_call_service({ domain: 'light', service: 'turn_off', target: { entity_id: 'light.kitchen' } })
})

test('automations: list with config, upsert, enable and disable', async () => {
  const listed = await tools.totem_home_list_automations({ withConfig: true })
  assert.equal(listed.count, listed.automations.length)
  assert.equal(listed.automations.find((a) => a.id === '1700000000001').config.alias, 'Morning lights')
  const made = await tools.totem_home_upsert_automation({ config: { alias: 'Agent made', triggers: [{ trigger: 'sun', event: 'sunset' }], actions: [{ action: 'scene.turn_on', target: { entity_id: 'scene.bedtime' } }] } })
  assert.equal(made.created, true)
  assert.match(made.id, /^totem_/)
  await waitFor(async () => (await service.listAutomations()).some((a) => a.id === made.id), { what: 'listed' })
  assert.equal((await tools.totem_home_set_automation_enabled({ id: made.id, enabled: false })).enabled, false)
  assert.equal((await tools.totem_home_set_automation_enabled({ id: made.id, enabled: true })).enabled, true)
  await assert.rejects(tools.totem_home_set_automation_enabled({ id: made.id }), /true or false/)
  await assert.rejects(tools.totem_home_upsert_automation({ config: { alias: 'Bad', triggers: [{ trigger: 'time', at: '01:00' }], actions: [{ action: 'shell_command.x' }] } }), /may not call/)
  await service.deleteAutomation(made.id)
})

test('brown noise: the local loop through its scripts, and a Music Assistant search for it refused', async () => {
  const before = fake.calls.length
  const missing = await tools.totem_home_brown_noise({ action: 'start' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /totem_brown_noise_on is missing/)
  assert.equal(fake.calls.length, before, 'nothing sent without the script')
  fake.addEntity({ entity_id: 'script.totem_brown_noise_on', state: 'off' })
  fake.addEntity({ entity_id: 'script.totem_brown_noise_off', state: 'off' })
  fake.addEntity({ entity_id: 'media_player.bedroom', state: 'idle' })
  await waitFor(async () => Boolean(await service.getState('script.totem_brown_noise_off')))
  const on = await tools.totem_home_brown_noise({ action: 'start' })
  assert.equal(on.ok, true)
  assert.equal(on.started, 'script.totem_brown_noise_on')
  assert.equal((await tools.totem_home_brown_noise({ action: 'stop' })).started, 'script.totem_brown_noise_off')
  assert.deepEqual(fake.calls.slice(before).map((c) => `${c.domain}.${c.service} ${c.data.entity_id}`), ['script.turn_on script.totem_brown_noise_on', 'script.turn_on script.totem_brown_noise_off'])
  await assert.rejects(tools.totem_home_brown_noise({ action: 'louder' }), /start or stop/)
  await assert.rejects(tools.totem_home_brown_noise({ action: 'start', sound: 'thunder' }), /brown, rain or ocean/)
  assert.match((await tools.totem_home_brown_noise({ action: 'start', sound: 'rain' })).error, /Rain is not set up.*totem_rain_on is missing/)
  fake.addEntity({ entity_id: 'script.totem_rain_on', state: 'off' })
  fake.addEntity({ entity_id: 'script.totem_ocean_on', state: 'off' })
  await waitFor(async () => Boolean(await service.getState('script.totem_ocean_on')))
  const rainBefore = fake.calls.length
  assert.equal((await tools.totem_home_brown_noise({ action: 'start', sound: 'rain' })).started, 'script.totem_rain_on')
  assert.equal((await tools.totem_home_brown_noise({ action: 'start', sound: 'ocean' })).started, 'script.totem_ocean_on')
  assert.deepEqual(fake.calls.slice(rainBefore).map((c) => c.data.entity_id), ['script.totem_rain_on', 'script.totem_ocean_on'])
  const sent = fake.calls.length
  await assert.rejects(
    tools.totem_home_call_service({ domain: 'music_assistant', service: 'play_media', target: { entity_id: 'media_player.bedroom' }, data: { media_id: 'Brown Noise', media_type: 'track' } }),
    (e: any) => e.code === 'local_brown_noise' && /totem_home_brown_noise/.test(e.message),
  )
  await assert.rejects(
    tools.totem_home_call_service({ domain: 'media_player', service: 'play_media', target: { entity_id: 'media_player.bedroom' }, data: { media: { media_content_id: 'brown noise', media_content_type: 'music' } } }),
    (e: any) => e.code === 'local_brown_noise',
  )
  assert.equal(fake.calls.length, sent, 'neither reached Home Assistant')
  fake.onService('media_player.play_media', () => [])
  await tools.totem_home_call_service({ domain: 'media_player', service: 'play_media', target: { entity_id: 'media_player.bedroom' }, data: { media_content_id: 'media-source://media_source/local/brown-noise/brown-noise-loop.flac', media_content_type: 'music' } })
  assert.equal(fake.calls.length, sent + 1)
})
