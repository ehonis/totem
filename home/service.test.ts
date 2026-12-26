// Run with: node --test home/service.test.ts
// The snapshot every Home surface reads, kept live from HA's events, and the
// control allowlist (docs/home-design.md §3), against home/testing/fake-ha.ts.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeClient } from './client.ts'
import { createHomeService } from './service.ts'
import { checkAutomationConfig, checkServiceCall, serviceAllowed } from './allowlist.ts'
import { fakeError, startFakeHa, waitFor } from './testing/fake-ha.ts'
import { OWNER_ACTOR } from '../logs/store.ts'

let fake
before(async () => { fake = await startFakeHa() })
after(async () => { await fake.close() })

function serviceFor({ satellite = '', speaker = '', target = fake } = {}) {
  const client = createHomeClient({ url: () => target.url, token: () => target.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  const service = createHomeService({ client, satelliteEntity: () => satellite, speakerEntity: () => speaker, registryDebounceMs: 10 })
  return { client, service }
}

test('the snapshot has the design’s shape, with areas through devices and filtered attributes', async () => {
  const { service } = serviceFor()
  try {
    const snap = await service.snapshot()
    assert.deepEqual(Object.keys(snap).sort(), ['areas', 'automations', 'entities', 'generatedAt', 'health', 'media', 'nextAlarm', 'scenes'])
    assert.deepEqual(snap.areas, [{ id: 'bedroom', name: 'Bedroom' }, { id: 'kitchen', name: 'Kitchen' }])
    const lamp = snap.entities.find((e) => e.id === 'light.bedroom_lamp')
    assert.deepEqual(Object.keys(lamp).sort(), ['areaId', 'attrs', 'available', 'domain', 'id', 'name', 'state'])
    assert.equal(lamp.areaId, 'bedroom', 'area comes from the device when the entity has none')
    assert.equal(lamp.name, 'Bedroom lamp')
    assert.equal(lamp.domain, 'light')
    assert.equal(snap.entities.find((e) => e.id === 'light.desk_lamp').areaId, 'bedroom')
    assert.deepEqual(snap.scenes, [{ id: 'scene.bedtime', name: 'Bedtime', areaId: 'bedroom' }])
    const speaker = snap.media.find((m) => m.id === 'media_player.voice_pe')
    assert.deepEqual(speaker, { id: 'media_player.voice_pe', name: 'Voice PE speaker', state: 'idle', volume: 0.4, muted: false })
    // entity_picture carries a proxy token in its URL: never passed on.
    assert.doesNotMatch(JSON.stringify(snap), /entity_picture|proxytoken/)
    assert.deepEqual(snap.automations.map((a) => [a.id, a.ownedByTotem, a.enabled, a.editable]).sort(), [
      ['1700000000001', false, true, true],
      ['totem_alarm_demo', true, true, true],
    ])
    assert.equal(snap.nextAlarm, null)
    assert.equal(snap.health.ha.ok, true)
    assert.match(snap.health.ha.detail, /2026\.10\.4/)
    // No entity named in settings: the first satellite, and the speaker on its device.
    assert.deepEqual(snap.health.satellite, { ok: true, detail: 'Voice PE: idle' })
    assert.deepEqual(snap.health.speaker, { ok: true, detail: 'Voice PE speaker: idle' })
    assert.ok(!Number.isNaN(Date.parse(snap.generatedAt)))
  } finally {
    await service.stop()
  }
})

test('health follows the configured satellite and speaker, and a muted speaker is not healthy', async () => {
  const { service } = serviceFor({ satellite: 'assist_satellite.nowhere', speaker: 'media_player.voice_pe' })
  try {
    let snap = await service.snapshot()
    assert.deepEqual(snap.health.satellite, { ok: false, detail: 'assist_satellite.nowhere not found' })
    fake.setState('media_player.voice_pe', undefined, { is_volume_muted: true })
    await waitFor(async () => (await service.snapshot()).health.speaker.ok === false, { what: 'muted speaker' })
    snap = await service.snapshot()
    assert.equal(snap.health.speaker.detail, 'Voice PE speaker: muted')
  } finally {
    fake.setState('media_player.voice_pe', undefined, { is_volume_muted: false })
    await service.stop()
  }
})

test('state_changed updates the snapshot and emits one entity delta with its derived item', async () => {
  const { service } = serviceFor()
  const events = []
  service.onEvent((ev) => events.push(ev))
  try {
    await service.snapshot()
    fake.setState('media_player.voice_pe', 'playing', { media_title: 'Brown noise', media_content_id: 'library://track/7', app_name: 'Music Assistant' })
    await waitFor(() => events.some((e) => e.type === 'entity' && e.entity.id === 'media_player.voice_pe'), { what: 'entity delta' })
    const delta = events.find((e) => e.type === 'entity')
    assert.equal(delta.entity.state, 'playing')
    assert.deepEqual(delta.media, { id: 'media_player.voice_pe', name: 'Voice PE speaker', state: 'playing', title: 'Brown noise', volume: 0.4, muted: false, source: 'local' })
    const snap = await service.snapshot()
    assert.equal(snap.media.find((m) => m.id === 'media_player.voice_pe').title, 'Brown noise')
    // A change only to attributes we do not pass on is not a delta.
    const count = events.length
    fake.setState('light.desk_lamp', undefined, { xy_color: [0.1, 0.2] })
    fake.setState('light.kitchen', 'on')
    await waitFor(() => events.some((e) => e.type === 'entity' && e.entity.id === 'light.kitchen'), { what: 'kitchen delta' })
    assert.equal(events.slice(count).filter((e) => e.type === 'entity' && e.entity.id === 'light.desk_lamp').length, 0)
    // New and removed entities.
    fake.addEntity({ entity_id: 'light.hall', state: 'on', area_id: 'kitchen', attributes: { friendly_name: 'Hall' } })
    await waitFor(async () => (await service.getState('light.hall'))?.state === 'on', { what: 'new entity' })
    fake.removeEntity('light.hall')
    await waitFor(() => events.some((e) => e.type === 'entity' && e.removed && e.entity.id === 'light.hall'), { what: 'removal' })
    assert.equal(await service.getState('light.hall'), null)
    // A player with a queue and repeat (a Music Assistant one) says so; the brown-noise button reads it.
    fake.setState('media_player.voice_pe', 'idle', { supported_features: 262144 | 2097152 | 512 })
    await waitFor(() => events.some((e) => e.type === 'entity' && e.media?.canRepeat), { what: 'features' })
    const features = (await service.snapshot()).media.find((m) => m.id === 'media_player.voice_pe')
    assert.equal(features.canRepeat, true)
    assert.equal(features.canEnqueue, true)
  } finally {
    fake.setState('media_player.voice_pe', 'idle', { media_title: null, media_content_id: null, app_name: null, supported_features: null })
    fake.setState('light.kitchen', 'off')
    await service.stop()
  }
})

test('after a reconnect the snapshot is read again, so changes made while away show', async () => {
  const { service } = serviceFor()
  try {
    await service.snapshot()
    fake.dropConnections()
    // Changed while no socket is open: no event can carry it.
    fake.states.get('switch.fan_plug').state = 'on'
    await waitFor(async () => (await service.getState('switch.fan_plug'))?.state === 'on', { what: 'reload after reconnect' })
  } finally {
    fake.states.get('switch.fan_plug').state = 'off'
    await service.stop()
  }
})

test('a registry change (an area renamed, an entity moved) reaches the snapshot', async () => {
  const { service } = serviceFor()
  try {
    await service.snapshot()
    fake.addArea({ area_id: 'office', name: 'Office' })
    fake.updateRegistry('switch.fan_plug', { area_id: 'office' })
    await waitFor(async () => (await service.getState('switch.fan_plug'))?.areaId === 'office', { what: 'registry reload' })
    assert.ok((await service.snapshot()).areas.some((a) => a.id === 'office'))
  } finally {
    await service.stop()
  }
})

test('the allowlist refuses homeassistant.restart, shell_command.* and admin automation calls with a 400', async () => {
  const { service } = serviceFor()
  try {
    const calls = fake.calls.length
    for (const [domain, svc] of [['homeassistant', 'restart'], ['shell_command', 'anything'], ['hassio', 'host_reboot'], ['recorder', 'purge'], ['automation', 'delete'], ['../light', 'turn_on']]) {
      await assert.rejects(service.callService({ domain, service: svc }), (e: any) => e.status === 400, `${domain}.${svc}`)
    }
    assert.equal(fake.calls.length, calls, 'nothing refused reached HA')
    await assert.rejects(service.callService({ domain: 'light', service: 'turn_on', target: { config_entry_id: 'x' } }), (e: any) => e.status === 400)
    const out = await service.callService({ domain: 'light', service: 'turn_on', target: { entity_id: 'light.kitchen' }, data: { brightness: 90 } })
    assert.equal(out.ok, true)
    assert.equal(out.changed[0].id, 'light.kitchen')
    assert.deepEqual(fake.calls.at(-1), { domain: 'light', service: 'turn_on', data: { brightness: 90, entity_id: 'light.kitchen' } })
    await service.callService({ domain: 'automation', service: 'trigger', target: { entity_id: 'automation.morning_lights' } })
  } finally {
    await service.callService({ domain: 'light', service: 'turn_off', target: { entity_id: 'light.kitchen' } }).catch(() => {})
    await service.stop()
  }
})

test('allowlist rules on their own', () => {
  assert.equal(serviceAllowed('light', 'turn_on'), true)
  assert.equal(serviceAllowed('script', 'totem_alarm_ring'), true)
  assert.equal(serviceAllowed('automation', 'reload'), true)
  assert.equal(serviceAllowed('automation', 'turn_off'), true)
  assert.equal(serviceAllowed('homeassistant', 'restart'), false)
  assert.equal(serviceAllowed('shell_command', 'x'), false)
  assert.deepEqual(checkServiceCall({ domain: 'light', service: 'turn_on', target: { entity_id: ['light.a', 'light.b'] } }).body, { entity_id: ['light.a', 'light.b'] })
  // An automation's actions pass the same allowlist, conditions are skipped, templated services refused.
  const ok = { alias: 'A', triggers: [{ trigger: 'time', at: '07:00' }], actions: [{ choose: [{ conditions: [{ condition: 'state', entity_id: 'x', state: 'on' }], sequence: [{ action: 'light.turn_on' }] }] }] }
  assert.equal(checkAutomationConfig(ok).alias, 'A')
  assert.throws(() => checkAutomationConfig({ ...ok, actions: [{ if: [], then: [{ service: 'shell_command.wipe' }] }] }), (e: any) => e.status === 400)
  assert.throws(() => checkAutomationConfig({ ...ok, actions: [{ action: '{{ "homeassistant.restart" }}' }] }), (e: any) => e.status === 400)
  assert.throws(() => checkAutomationConfig({ ...ok, actions: [{ service_template: 'light.turn_on' }] }), (e: any) => e.status === 400)
  assert.throws(() => checkAutomationConfig({ ...ok, actions: [{ action: 'automation.delete' }] }), (e: any) => e.status === 400)
  assert.throws(() => checkAutomationConfig({ alias: 'A', actions: [{ action: 'light.turn_on' }] }), (e: any) => e.status === 400)
})

test('automations: create with a totem_ id, read, disable, trigger, replace and delete', async () => {
  const { service } = serviceFor()
  try {
    const config = { alias: 'Evening lamp', triggers: [{ trigger: 'time', at: '19:00:00' }], actions: [{ action: 'light.turn_on', target: { entity_id: 'light.desk_lamp' } }] }
    const made = await service.upsertAutomation({ config })
    assert.equal(made.created, true)
    assert.match(made.id, /^totem_[a-z0-9]+$/)
    await waitFor(async () => (await service.listAutomations()).some((a) => a.id === made.id), { what: 'new automation listed' })
    const listed = (await service.listAutomations()).find((a) => a.id === made.id)
    assert.equal(listed.ownedByTotem, true)
    assert.equal((await service.getAutomation(made.id)).config.alias, 'Evening lamp')
    const off = await service.runAutomation(made.id, 'disable')
    assert.equal(off.enabled, false)
    await service.runAutomation(made.id, 'trigger')
    assert.deepEqual(fake.calls.at(-1), { domain: 'automation', service: 'trigger', data: { entity_id: off.entityId } })
    await service.upsertAutomation({ id: made.id, config: { ...config, alias: 'Evening lamp 2' } })
    assert.equal((await service.getAutomation(made.id)).config.alias, 'Evening lamp 2')
    await assert.rejects(service.upsertAutomation({ config: { ...config, actions: [{ action: 'shell_command.rm' }] } }), (e: any) => e.status === 400)
    // HA's own refusal comes through as a 400 with its reason.
    await assert.rejects(service.upsertAutomation({ id: 'totem_bad', config: { ...config, triggers: [{ trigger: 'nonsense' }] } }), (e: any) => e.status === 400 && /Invalid trigger/.test(e.message))
    await service.deleteAutomation(made.id)
    await waitFor(async () => !(await service.listAutomations()).some((a) => a.id === made.id), { what: 'deleted' })
    await assert.rejects(service.runAutomation(made.id, 'enable'), (e: any) => e.status === 404)
  } finally {
    await service.stop()
  }
})

test('listEntities filters by domain, area and words', async () => {
  const { service } = serviceFor()
  try {
    const lights = await service.listEntities({ domain: 'light' })
    assert.deepEqual(lights.entities.map((e) => e.id).sort(), ['light.bedroom_lamp', 'light.desk_lamp', 'light.kitchen'])
    assert.deepEqual((await service.listEntities({ areaId: 'kitchen' })).entities.map((e) => e.id), ['light.kitchen'])
    assert.deepEqual((await service.listEntities({ query: 'desk lamp' })).entities.map((e) => e.id), ['light.desk_lamp'])
    const one = await service.listEntities({ domain: 'light', limit: 1 })
    assert.equal(one.entities.length, 1)
    assert.equal(one.truncated, true)
    assert.equal(one.count, 3)
  } finally {
    await service.stop()
  }
})

test('where people are never leaves the service: no person, tracker, zone or location sensor anywhere', async () => {
  const location = [
    { entity_id: 'person.owner', state: 'home', attributes: { friendly_name: 'Owner', latitude: 1.5, longitude: 2.5, gps_accuracy: 10 } },
    { entity_id: 'device_tracker.phone', state: 'home', attributes: { friendly_name: 'Phone', latitude: 1.5, longitude: 2.5 } },
    { entity_id: 'zone.home', state: '1', attributes: { friendly_name: 'Home', latitude: 1.5, longitude: 2.5, radius: 100 } },
    { entity_id: 'sensor.phone_geocoded_location', state: '1 Main St', attributes: { friendly_name: 'Phone geocoded location' } },
    { entity_id: 'sensor.phone_latitude', state: '1.5', attributes: { friendly_name: 'Phone latitude', unit_of_measurement: '°' } },
  ]
  for (const e of location) fake.addEntity(e)
  const { service } = serviceFor()
  const events = []
  service.onEvent((ev) => events.push(ev))
  try {
    const all = JSON.stringify(await service.snapshot())
    for (const e of location) assert.equal(all.includes(e.entity_id), false, e.entity_id)
    assert.doesNotMatch(all, /latitude|Main St/)
    assert.equal((await service.listEntities({})).entities.some((e) => location.some((l) => l.entity_id === e.id)), false)
    assert.equal((await service.listEntities({ domain: 'person' })).count, 0)
    assert.equal(await service.getState('person.owner'), null)
    assert.equal(await service.getState('sensor.phone_geocoded_location'), null)
    // A move is not an event either.
    fake.setState('person.owner', 'away', { latitude: 3.5 })
    fake.setState('light.kitchen', 'on')
    await waitFor(() => events.some((e) => e.type === 'entity' && e.entity.id === 'light.kitchen'), { what: 'kitchen delta' })
    assert.equal(JSON.stringify(events).includes('person.owner'), false)
  } finally {
    for (const e of location) fake.removeEntity(e.entity_id)
    fake.setState('light.kitchen', 'off')
    await service.stop()
  }
})

test('alarm automations (totem_alarm_*) are refused by the generic write and delete paths', async () => {
  const { service } = serviceFor()
  try {
    const config = { alias: 'Hijack', triggers: [{ trigger: 'time', at: '03:00:00' }], actions: [{ action: 'light.turn_on' }] }
    const puts = fake.requests.length
    await assert.rejects(service.upsertAutomation({ id: 'totem_alarm_demo', config }), (e: any) => e.status === 400 && e.code === 'reserved')
    await assert.rejects(service.deleteAutomation('totem_alarm_demo'), (e: any) => e.status === 400 && e.code === 'reserved')
    assert.equal(fake.requests.length, puts, 'nothing reached HA')
    assert.equal(fake.automationConfigs.get('totem_alarm_demo').alias, 'Totem alarm demo')
    // A new automation never gets an alarm's id.
    const made = await service.upsertAutomation({ config })
    assert.equal(made.id.startsWith('totem_alarm_'), false)
    await service.deleteAutomation(made.id)
  } finally {
    await service.stop()
  }
})

test('every committed write is audited once, with the adapter’s actor; a refusal once, as denied', async () => {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const entries = []
  const service = createHomeService({ client, audit: (entry, ctx) => entries.push({ ...entry, ...ctx }) })
  const ctx = { actor: 'claude', channel: 'mcp' }
  try {
    await service.snapshot()
    await service.callService({ domain: 'light', service: 'turn_on', target: { entity_id: 'light.kitchen' } }, ctx)
    await assert.rejects(service.callService({ domain: 'homeassistant', service: 'restart' }, ctx))
    const made = await service.upsertAutomation({ config: { alias: 'Audited', triggers: [{ trigger: 'time', at: '09:00:00' }], actions: [{ action: 'light.turn_off' }] } }, ctx)
    await waitFor(async () => (await service.listAutomations()).some((a) => a.id === made.id), { what: 'listed' })
    await service.runAutomation(made.id, 'disable', { actor: OWNER_ACTOR, channel: 'web', auth: 'session' })
    await service.deleteAutomation(made.id, { actor: OWNER_ACTOR, channel: 'web', auth: 'session' })
    assert.deepEqual(entries.map((e) => [e.action, e.target, e.actor, e.channel, e.status || 'ok']), [
      ['home.call_service', 'light.turn_on', 'claude', 'mcp', 'ok'],
      ['home.call_service', 'homeassistant.restart', 'claude', 'mcp', 'denied'],
      ['home.automation.upsert', made.id, 'claude', 'mcp', 'ok'],
      ['home.automation.disable', made.id, OWNER_ACTOR, 'web', 'ok'],
      ['home.automation.delete', made.id, OWNER_ACTOR, 'web', 'ok'],
    ])
    assert.deepEqual(entries[0].detail, { targets: ['light.kitchen'], changed: 1 })
    assert.match(entries[1].error, /not allowed/)
    assert.equal(entries[4].auth, 'session')
  } finally {
    await service.callService({ domain: 'light', service: 'turn_off', target: { entity_id: 'light.kitchen' } }).catch(() => {})
    await service.stop()
  }
})

test('location by integration first: a phone’s or tracker’s entities are hidden whatever they are called', async () => {
  const location = [
    { entity_id: 'sensor.pixel_battery_level', state: '80', platform: 'mobile_app', attributes: { friendly_name: 'Pixel battery' } },
    { entity_id: 'sensor.pixel_ssid', state: 'HomeNet', platform: 'mobile_app', attributes: { friendly_name: 'Pixel Wi-Fi' } },
    { entity_id: 'sensor.renamed_thing', state: '1 Main St', platform: 'fake', attributes: { friendly_name: 'Thing', Location: ['1.5', '2.5'] } },
    { entity_id: 'sensor.home_nearest_distance', state: '1200', platform: 'proximity', attributes: { friendly_name: 'Nearest' } },
    { entity_id: 'proximity.home', state: '3', platform: 'proximity', attributes: { friendly_name: 'Home', dir_of_travel: 'towards' } },
    { entity_id: 'sensor.car_tracker', state: 'x', platform: 'life360', attributes: { friendly_name: 'Car' } },
    { entity_id: 'sensor.router_bssid', state: 'aa:bb', platform: 'fake', attributes: { friendly_name: 'Router' } },
    { entity_id: 'sensor.commute', state: '25', platform: 'waze_travel_time', attributes: { friendly_name: 'Commute', unit_of_measurement: 'min' } },
    { entity_id: 'sensor.site', state: '37.4,-122.1', platform: 'template', attributes: { friendly_name: 'Site' } },
  ]
  for (const e of location) fake.addEntity(e)
  const { service } = serviceFor()
  try {
    const all = JSON.stringify(await service.snapshot())
    for (const e of location) assert.equal(all.includes(e.entity_id), false, e.entity_id)
    for (const e of location) assert.equal(await service.getState(e.entity_id), null, e.entity_id)
    assert.equal((await service.listEntities({ query: 'pixel' })).count, 0)
  } finally {
    for (const e of location) fake.removeEntity(e.entity_id)
    await service.stop()
  }
})

test('the alarm engine’s automations and helpers, and configuration buttons, are reserved', async () => {
  fake.addEntity({ entity_id: 'automation.wake_up', state: 'on', attributes: { id: 'totem_alarm_wake', friendly_name: 'Wake up' } })
  fake.addEntity({ entity_id: 'button.router_restart', state: 'unknown', entity_category: 'config', attributes: { friendly_name: 'Restart' } })
  fake.addEntity({ entity_id: 'button.doorbell_chime', state: 'unknown', attributes: { friendly_name: 'Chime' } })
  const { service } = serviceFor()
  const calls = fake.calls.length
  try {
    await service.snapshot()
    // An alarm automation by its config id, whatever its entity is called; and by name.
    await assert.rejects(service.callService({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.wake_up' } }), (e: any) => e.code === 'reserved')
    await assert.rejects(service.runAutomation('totem_alarm_wake', 'disable'), (e: any) => e.code === 'reserved')
    await assert.rejects(service.runAutomation('totem_alarm_demo', 'trigger'), (e: any) => e.code === 'reserved')
    await assert.rejects(service.callService({ domain: 'input_text', service: 'set_value', target: { entity_id: 'input_text.totem_away_days' }, data: { value: '' } }), (e: any) => e.code === 'reserved')
    await assert.rejects(service.upsertAutomation({ config: { alias: 'Sneaky', triggers: [{ trigger: 'time', at: '04:00:00' }], actions: [{ action: 'automation.turn_off', target: { entity_id: 'automation.wake_up' } }] } }), (e: any) => e.code === 'reserved')
    // A configuration button is admin; a plain one is a device.
    await assert.rejects(service.callService({ domain: 'button', service: 'press', target: { entity_id: 'button.router_restart' } }), (e: any) => e.code === 'reserved')
    assert.equal(fake.calls.length, calls, 'nothing refused reached HA')
    assert.equal((await service.callService({ domain: 'button', service: 'press', target: { entity_id: 'button.doorbell_chime' } })).ok, true)
  } finally {
    for (const id of ['automation.wake_up', 'button.router_restart', 'button.doorbell_chime']) fake.removeEntity(id)
    await service.stop()
  }
})

test('restarts run one at a time: three at once leave one socket and one set of subscriptions', async () => {
  const { service } = serviceFor()
  try {
    await service.snapshot()
    await Promise.all([service.restart(), service.restart(), service.restart()])
    await waitFor(() => fake.connections() === 1, { what: 'one socket' })
    assert.equal(fake.subscriptions().length, 4)
    assert.ok((await service.snapshot()).entities.length > 0)
  } finally {
    await service.stop()
  }
})

test('fail closed: before the cache is read, registry-checked calls are refused whatever the spelling', async () => {
  const { service } = serviceFor()
  try {
    // Never started: no states, no registry.
    for (const input of [
      { domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.wake_up' } },
      { domain: ' Automation ', service: 'turn_off', target: { entity_id: 'automation.wake_up' } },
      { domain: 'button', service: 'press', target: { entity_id: 'button.doorbell_chime' } },
      { domain: 'input_text', service: 'set_value', target: { entity_id: 'input_text.notes' }, data: { value: 'x' } },
    ]) {
      assert.throws(() => service.checkCall(input), (e: any) => e.code === 'not_ready' && e.status === 503, JSON.stringify(input))
    }
    assert.ok(service.checkCall({ domain: 'light', service: 'turn_on', target: { entity_id: 'light.kitchen' } }))
    // Once read, the same call is judged on what HA says.
    await service.snapshot()
    assert.ok(service.checkCall({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.morning_lights' } }))
  } finally {
    await service.stop()
  }
})

test('no entity events before the first read; while a registry reload is pending, unregistered entities stay hidden', async () => {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const service = createHomeService({ client, registryDebounceMs: 300 })
  const events = []
  service.onEvent((ev) => events.push(ev))
  try {
    await service.snapshot()
    // HA says the registry changed, then a new entity appears before the reload lands.
    fake.fireEvent('entity_registry_updated', { action: 'create', entity_id: 'sensor.pixel_steps' })
    await new Promise((resolve) => setTimeout(resolve, 30))
    fake.states.set('sensor.pixel_steps', { entity_id: 'sensor.pixel_steps', state: '9000', attributes: { friendly_name: 'Steps' }, last_changed: '', last_updated: '', context: {} })
    fake.fireEvent('state_changed', { entity_id: 'sensor.pixel_steps', old_state: null, new_state: fake.states.get('sensor.pixel_steps') })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(await service.getState('sensor.pixel_steps'), null, 'hidden until its platform is known')
    assert.equal(events.some((e) => e.type === 'entity' && e.entity?.id === 'sensor.pixel_steps'), false)
  } finally {
    fake.states.delete('sensor.pixel_steps')
    await service.stop()
  }
})

test('the word layer is narrow: a Wi-Fi plug or a garage distance sensor stays visible', async () => {
  const plain = [
    { entity_id: 'switch.wifi_plug', state: 'on', attributes: { friendly_name: 'Wi-Fi plug' } },
    { entity_id: 'sensor.garage_distance', state: '40', attributes: { friendly_name: 'Garage distance', unit_of_measurement: 'cm' } },
  ]
  const hidden = [
    { entity_id: 'sensor.phone_wifi_connection', state: 'HomeNet', attributes: { friendly_name: 'Phone Wi-Fi connection' } },
    { entity_id: 'sensor.home_distance_to_owner', state: '3', attributes: { friendly_name: 'Distance' } },
  ]
  for (const e of [...plain, ...hidden]) fake.addEntity(e)
  const { service } = serviceFor()
  try {
    await service.snapshot()
    for (const e of plain) assert.ok(await service.getState(e.entity_id), e.entity_id)
    for (const e of hidden) assert.equal(await service.getState(e.entity_id), null, e.entity_id)
  } finally {
    for (const e of [...plain, ...hidden]) fake.removeEntity(e.entity_id)
    await service.stop()
  }
})

test('a change that arrives while the first read is still out is not sent as an event', async () => {
  const { service } = serviceFor()
  const events = []
  service.onEvent((ev) => events.push(ev))
  let release
  const held = new Promise((resolve) => { release = resolve })
  fake.onCommand('get_states', async () => { await held; return [...fake.states.values()] })
  try {
    const starting = service.start()
    await waitFor(() => fake.subscriptions().some((s) => s.eventType === 'state_changed'), { what: 'subscribed' })
    fake.setState('light.kitchen', 'on')
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(events.filter((e) => e.type === 'entity').length, 0, 'no entity event before the first read')
    release()
    await starting
    assert.equal((await service.getState('light.kitchen')).state, 'on', 'the read carries it')
  } finally {
    fake.offCommand('get_states')
    fake.setState('light.kitchen', 'off')
    await service.stop()
  }
})

test('a new entity whose state comes before the registry’s word is held until the registry is read', async () => {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const service = createHomeService({ client, registryDebounceMs: 150 })
  const events = []
  service.onEvent((ev) => events.push(ev))
  try {
    await service.snapshot()
    // HA writes the state first and says nothing of the registry yet.
    fake.entityRegistry.set('sensor.newphone_conn_type', { entity_id: 'sensor.newphone_conn_type', platform: 'mobile_app', area_id: null, device_id: null, hidden_by: null })
    const state = { entity_id: 'sensor.newphone_conn_type', state: 'wifi', attributes: { friendly_name: 'Connection' }, last_changed: '', last_updated: '', context: {} }
    fake.states.set(state.entity_id, state)
    fake.fireEvent('state_changed', { entity_id: state.entity_id, old_state: null, new_state: state })
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(events.some((e) => e.type === 'entity' && e.entity?.id === state.entity_id), false)
    assert.equal(await service.getState(state.entity_id), null, 'its platform is known now: hidden')
    // A YAML entity the registry never lists still shows once the read is done.
    const yaml = { entity_id: 'sensor.yaml_thing', state: '1', attributes: { friendly_name: 'YAML thing' }, last_changed: '', last_updated: '', context: {} }
    fake.states.set(yaml.entity_id, yaml)
    fake.fireEvent('state_changed', { entity_id: yaml.entity_id, old_state: null, new_state: yaml })
    await waitFor(async () => (await service.getState(yaml.entity_id))?.state === '1', { what: 'unregistered entity shown after the read' })
  } finally {
    fake.entityRegistry.delete('sensor.newphone_conn_type')
    fake.states.delete('sensor.newphone_conn_type')
    fake.states.delete('sensor.yaml_thing')
    await service.stop()
  }
})

const registryReads = () => fake.commands.filter((c) => c.type === 'config/entity_registry/list').length

test('a failed registry read is retried, so registry-checked calls do not stay refused', async () => {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const service = createHomeService({ client, registryDebounceMs: 20, registrySettleMs: 3000 })
  let failures = 1
  try {
    await service.snapshot()
    fake.onCommand('config/entity_registry/list', () => {
      if (failures-- > 0) throw fakeError('home_assistant_error', 'registry busy')
      return [...fake.entityRegistry.values()]
    })
    const reads = registryReads()
    fake.fireEvent('entity_registry_updated', { action: 'update', entity_id: 'light.kitchen' })
    await waitFor(() => registryReads() > reads, { what: 'the read that fails' })
    // No further event arrives; the retry alone clears it, and the call waits for it.
    const out = await service.callService({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.morning_lights' } })
    assert.equal(out.ok, true)
  } finally {
    fake.offCommand('config/entity_registry/list')
    await service.callService({ domain: 'automation', service: 'turn_on', target: { entity_id: 'automation.morning_lights' } }).catch(() => {})
    await service.stop()
  }
})

test('a steady stream of registry changes cannot starve the read (maximum wait)', async () => {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const service = createHomeService({ client, registryDebounceMs: 200, registryMaxWaitMs: 300 })
  try {
    await service.snapshot()
    const before = registryReads()
    const started = Date.now()
    while (Date.now() - started < 700) {
      fake.fireEvent('entity_registry_updated', { action: 'update', entity_id: 'light.kitchen' })
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(registryReads() - before >= 1, 'read at least once during the stream')
  } finally {
    await service.stop()
  }
})

test('a read that was out when the registry changed again does not clear pending or show what it missed', async () => {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const service = createHomeService({ client, registryDebounceMs: 10, registrySettleMs: 200 })
  const gates = []
  const reply = []
  let open = false
  try {
    await service.snapshot()
    const oldList = [...fake.entityRegistry.values()]
    // Each read waits for its own gate; the first answers with the list from before the phone.
    fake.onCommand('config/entity_registry/list', async () => {
      const n = reply.length
      reply.push(null)
      if (!open) await new Promise((resolve) => { gates[n] = resolve })
      return n === 0 ? oldList : [...fake.entityRegistry.values()]
    })
    fake.fireEvent('entity_registry_updated', { action: 'update', entity_id: 'light.kitchen' })
    await waitFor(() => gates[0], { what: 'first read out' })
    // While it is out, the phone's entity is registered and its state arrives.
    fake.entityRegistry.set('sensor.phone_conn', { entity_id: 'sensor.phone_conn', platform: 'mobile_app', area_id: null, device_id: null, hidden_by: null })
    fake.fireEvent('entity_registry_updated', { action: 'create', entity_id: 'sensor.phone_conn' })
    await waitFor(() => gates[1], { what: 'second read out' })
    const state = { entity_id: 'sensor.phone_conn', state: 'wifi', attributes: { friendly_name: 'Phone' }, last_changed: '', last_updated: '', context: {} }
    fake.states.set(state.entity_id, state)
    fake.fireEvent('state_changed', { entity_id: state.entity_id, old_state: null, new_state: state })
    // The stale read answers first: it must not clear pending or apply its old list.
    gates[0]()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.throws(() => service.checkCall({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.morning_lights' } }), (e: any) => e.code === 'not_ready')
    assert.equal(await service.getState('sensor.phone_conn'), null, 'hidden while its read is out')
    // The current read lands: settled, and the phone's platform hides it for good. On a busy
    // machine one more read can start after this, so later ones are answered at once.
    open = true
    for (let i = 1; i < gates.length; i++) gates[i]?.()
    await waitFor(() => { try { return service.checkCall({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.morning_lights' } }) } catch { return false } }, { what: 'settled' })
    assert.equal(await service.getState('sensor.phone_conn'), null)
  } finally {
    for (const g of gates) g?.()
    fake.offCommand('config/entity_registry/list')
    fake.entityRegistry.delete('sensor.phone_conn')
    fake.states.delete('sensor.phone_conn')
    await service.stop()
  }
})

test('create then enable waits out the registry read; a read that never comes is a 503 not_ready', async () => {
  const { service } = serviceFor()
  try {
    await service.snapshot()
    const made = await service.upsertAutomation({ config: { alias: 'Then enable', triggers: [{ trigger: 'time', at: '05:30:00' }], actions: [{ action: 'light.turn_on' }] } })
    fake.fireEvent('entity_registry_updated', { action: 'create', entity_id: 'automation.then_enable' })
    await waitFor(async () => (await service.listAutomations()).some((a) => a.id === made.id), { what: 'listed' })
    assert.equal((await service.runAutomation(made.id, 'disable')).enabled, false)
    await service.deleteAutomation(made.id)
  } finally {
    await service.stop()
  }
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const slow = createHomeService({ client, registryDebounceMs: 10, registrySettleMs: 150 })
  try {
    await slow.snapshot()
    fake.onCommand('config/entity_registry/list', () => new Promise(() => {}))
    const reads = registryReads()
    fake.fireEvent('entity_registry_updated', { action: 'update', entity_id: 'light.kitchen' })
    await waitFor(() => registryReads() > reads, { what: 'the read that never answers' })
    await assert.rejects(slow.callService({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.morning_lights' } }),
      (e: any) => e.status === 503 && e.code === 'not_ready')
  } finally {
    fake.offCommand('config/entity_registry/list')
    await slow.stop()
  }
})

test('after a reconnect, a registry read that a change overtook is still applied, so the first snapshot hides what was hidden meanwhile', async () => {
  fake.addEntity({ entity_id: 'switch.secret_heater', state: 'on', platform: 'shelly' })
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0, backoff: { min: 20, max: 80 } })
  const service = createHomeService({ client, registryDebounceMs: 50 })
  const snaps = []
  try {
    await service.snapshot()
    assert.ok(await service.getState('switch.secret_heater'))
    service.onEvent((e) => { if (e.type === 'snapshot') snaps.push(e.snapshot) })
    fake.onCommand('config/entity_registry/list', async () => {
      const list = [...fake.entityRegistry.values()].map((e) => ({ ...e }))
      await new Promise((resolve) => setTimeout(resolve, 200))
      return list
    })
    fake.dropConnections()
    fake.entityRegistry.get('switch.secret_heater').hidden_by = 'user' // hidden while Totem was away
    await waitFor(() => client.status().connected, { what: 'reconnected' })
    await new Promise((resolve) => setTimeout(resolve, 60))
    fake.fireEvent('entity_registry_updated', { action: 'update', entity_id: 'light.kitchen' }) // overtakes the reconnect's read
    await waitFor(() => snaps.length, { what: 'snapshot after reconnect' })
    assert.equal(snaps[0].entities.some((e) => e.id === 'switch.secret_heater'), false)
  } finally {
    fake.offCommand('config/entity_registry/list')
    fake.removeEntity('switch.secret_heater')
    await service.stop()
  }
})

test('create, then run the automation at once: the lookup waits for the read the create caused', async () => {
  const { service } = serviceFor()
  try {
    await service.snapshot()
    for (let i = 0; i < 3; i++) {
      const made = await service.upsertAutomation({ config: { alias: `Fresh now ${i}`, triggers: [{ trigger: 'time', at: '03:00:00' }], actions: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen' } }] } })
      const out = await service.runAutomation(made.id, 'disable') // no waitFor(listed) first
      assert.equal(out.enabled, false)
      await service.deleteAutomation(made.id)
    }
  } finally {
    await service.stop()
  }
})

test('a call waiting on the registry is let go only once the cache is loaded (a restart while it waits)', async () => {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const service = createHomeService({ client, registryDebounceMs: 10, registrySettleMs: 3000 })
  const gates = []
  try {
    await service.snapshot()
    fake.onCommand('config/entity_registry/list', async () => {
      await new Promise((resolve) => gates.push(resolve))
      return [...fake.entityRegistry.values()]
    })
    const reads = gates.length
    fake.fireEvent('entity_registry_updated', { action: 'update', entity_id: 'light.kitchen' })
    await waitFor(() => gates.length > reads, { what: 'read held' })
    const call = service.callService({ domain: 'automation', service: 'turn_on', target: { entity_id: 'automation.morning_lights' } })
    const restarting = service.restart()
    await waitFor(() => gates.length > reads + 1, { what: 'restart read held' })
    fake.offCommand('config/entity_registry/list')
    for (const g of gates) g()
    await restarting
    assert.equal((await call).ok, true)
  } finally {
    fake.offCommand('config/entity_registry/list')
    for (const g of gates) g()
    await service.stop()
  }
})

test('a call refused because the cache is not ready is audited as skipped, not as a policy denial', async () => {
  const client = createHomeClient({ url: () => fake.url, token: () => fake.token, pingEveryMs: 0 })
  const entries = []
  const service = createHomeService({ client, registryDebounceMs: 10, registrySettleMs: 100, audit: (entry) => entries.push(entry) })
  try {
    await service.snapshot()
    fake.onCommand('config/entity_registry/list', () => new Promise(() => {}))
    const reads = fake.commands.filter((c) => c.type === 'config/entity_registry/list').length
    fake.fireEvent('entity_registry_updated', { action: 'update', entity_id: 'light.kitchen' })
    await waitFor(() => fake.commands.filter((c) => c.type === 'config/entity_registry/list').length > reads, { what: 'read out' })
    await assert.rejects(service.callService({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.morning_lights' } }), (e: any) => e.code === 'not_ready')
    assert.deepEqual(entries.map((e) => [e.action, e.status]), [['home.call_service', 'skipped']])
    assert.deepEqual(entries[0].detail, { notReady: true })
  } finally {
    fake.offCommand('config/entity_registry/list')
    await service.stop()
  }
})

test('ownedByTotem: alarms and what Totem created, not any totem_ prefix (totem-home ships totem_stt_fallback)', async () => {
  const { newAutomationId, totemOwned } = await import('./service.ts')
  const at = new Date('2026-11-28T01:30:00Z')
  for (let i = 0; i < 50; i++) assert.equal(totemOwned(newAutomationId(at), at), true, 'every id Totem makes is its own')
  assert.equal(totemOwned('totem_mwzqcljate8d', at), true, 'one made before this change')
  assert.equal(totemOwned('totem_alarm_wake_0630_qyr9', at), true)
  assert.equal(totemOwned('totem_alarm_wake_0630_qyr9_sunrise', at), true)
  for (const id of ['totem_stt_fallback', 'totem_wakeuplights', 'totem_bedtimes1', 'totem_', 'totemabc', '1700000000001', null]) {
    assert.equal(totemOwned(id, at), false, `${id} is not Totem's`)
  }
  // A creation time in the future is no id Totem made.
  assert.equal(totemOwned(`totem_${(at.getTime() + 30 * 86_400_000).toString(36)}abcd`, at), false)

  const { service } = serviceFor()
  try {
    fake.addEntity({ entity_id: 'automation.totem_stt_fallback', state: 'on', attributes: { id: 'totem_stt_fallback', friendly_name: 'Totem STT fallback' } })
    await waitFor(async () => (await service.listAutomations()).some((a) => a.id === 'totem_stt_fallback'), { what: 'package automation listed' })
    assert.equal((await service.listAutomations()).find((a) => a.id === 'totem_stt_fallback').ownedByTotem, false)
  } finally { await service.stop() }
})
