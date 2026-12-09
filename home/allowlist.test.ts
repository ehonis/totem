// Run with: node --test home/allowlist.test.ts
// What Totem may ask Home Assistant to do (docs/home-design.md §3): per domain and
// per service for direct calls, and per action type for an automation's steps.
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkAutomationConfig, checkServiceCall, serviceAllowed } from './allowlist.ts'

const refused = (fn, re = /./) => assert.throws(fn, (e: any) => e.status === 400 && re.test(e.message))
const auto = (actions, extra = {}) => ({ alias: 'A', triggers: [{ trigger: 'time', at: '07:00:00' }], actions, ...extra })

test('services are allowed per domain and per service', () => {
  for (const [d, s] of [['light', 'turn_on'], ['switch', 'toggle'], ['scene', 'turn_on'], ['script', 'totem_alarm_ring'], ['script', 'turn_on'],
    ['media_player', 'volume_set'], ['tts', 'speak'], ['automation', 'reload'], ['assist_satellite', 'announce'], ['button', 'press']]) {
    assert.equal(serviceAllowed(d, s), true, `${d}.${s}`)
  }
  for (const [d, s] of [['scene', 'apply'], ['scene', 'create'], ['scene', 'delete'], ['homeassistant', 'restart'], ['shell_command', 'x'],
    ['automation', 'delete'], ['light', 'reload_everything'], ['media_player', 'browse_media'], ['tts', 'clear_cache'], ['tts', 'cloud_say'], ['hassio', 'host_reboot']]) {
    assert.equal(serviceAllowed(d, s), false, `${d}.${s}`)
  }
})

test('scene.apply and scene.create, which set any entity’s state, are refused', () => {
  refused(() => checkServiceCall({ domain: 'scene', service: 'apply', data: { entities: { 'lock.front_door': 'unlocked' } } }), /scene\.apply is not allowed/)
  refused(() => checkServiceCall({ domain: 'scene', service: 'create', data: { scene_id: 'x', entities: { 'lock.front_door': 'unlocked' } } }))
  assert.equal(checkServiceCall({ domain: 'scene', service: 'turn_on', target: { entity_id: 'scene.bedtime' } }).body.entity_id, 'scene.bedtime')
})

test('a call targets only entities in its own domain', () => {
  refused(() => checkServiceCall({ domain: 'light', service: 'turn_off', data: { entity_id: 'lock.front_door' } }), /only target light/)
  refused(() => checkServiceCall({ domain: 'switch', service: 'turn_on', target: { entity_id: ['switch.fan', 'cover.garage'] } }))
  assert.deepEqual(checkServiceCall({ domain: 'music_assistant', service: 'play_media', target: { entity_id: 'media_player.voice_pe' } }).body, { entity_id: 'media_player.voice_pe' })
  assert.equal(checkServiceCall({ domain: 'light', service: 'turn_off', target: { entity_id: 'all' } }).body.entity_id, 'all')
})

test('automation steps are walked by type: service calls through the allowlist', () => {
  assert.equal(checkAutomationConfig(auto([{ action: 'light.turn_on', target: { entity_id: 'light.lamp' } }])).alias, 'A')
  refused(() => checkAutomationConfig(auto([{ action: 'shell_command.x' }])), /shell_command\.x/)
  refused(() => checkAutomationConfig(auto([{ service: 'homeassistant.restart' }])))
  refused(() => checkAutomationConfig(auto([{ action: 'scene.apply', data: { entities: { 'lock.front_door': 'unlocked' } } }])))
  refused(() => checkAutomationConfig(auto([{ action: "{{ 'shell_command' }}.x" }])), /templated/)
  refused(() => checkAutomationConfig(auto([{ service_template: 'light.turn_on' }])))
  // Deep inside choose / if / repeat / parallel / sequence.
  refused(() => checkAutomationConfig(auto([{ choose: [{ conditions: [], sequence: [{ if: [], then: [{ repeat: { count: 1, sequence: [{ parallel: [{ sequence: [{ action: 'shell_command.x' }] }] }] } }] }] }] }])))
  refused(() => checkAutomationConfig(auto([{ choose: [], default: [{ action: 'shell_command.x' }] }])))
  refused(() => checkAutomationConfig(auto([{ if: [], then: [], else: { action: 'shell_command.x' } }])))
})

test('device actions pass only as an allowed service; event steps and unknown types are refused', () => {
  refused(() => checkAutomationConfig(auto([{ device_id: 'd1', domain: 'lock', entity_id: 'lock.front', type: 'unlock' }])), /device action/)
  refused(() => checkAutomationConfig(auto([{ device_id: 'd1', domain: 'alarm_control_panel', entity_id: 'alarm_control_panel.home', type: 'disarm' }])))
  refused(() => checkAutomationConfig(auto([{ device_id: 'd1', domain: 'cover', entity_id: 'cover.garage', type: 'open' }])))
  assert.ok(checkAutomationConfig(auto([{ device_id: 'd1', domain: 'light', entity_id: 'light.lamp', type: 'turn_on' }])))
  refused(() => checkAutomationConfig(auto([{ event: 'call_service', event_data: { domain: 'shell_command', service: 'x' } }])), /event steps/)
  refused(() => checkAutomationConfig(auto([{ event: 'homeassistant_stop' }])), /event steps/)
  refused(() => checkAutomationConfig(auto([{ conditions: [{ action: 'shell_command.x' }] }])), /unknown type/)
  refused(() => checkAutomationConfig(auto({})), /unknown type/)
  // One type per step, and a condition never calls anything.
  refused(() => checkAutomationConfig(auto([{ condition: 'state', entity_id: 'x', state: 'on', action: 'shell_command.x' }])), /one type/)
  refused(() => checkAutomationConfig(auto([{ if: [{ action: 'shell_command.x' }], then: [] }])), /condition cannot/)
})

test('the steps that run nothing pass', () => {
  assert.ok(checkAutomationConfig(auto([
    { delay: '00:01:00' }, { wait_template: '{{ true }}' }, { condition: 'state', entity_id: 'light.lamp', state: 'on' },
    { condition: 'device', device_id: 'd1', domain: 'light', type: 'is_on', entity_id: 'light.lamp' },
    { wait_for_trigger: [{ trigger: 'state', entity_id: 'light.lamp' }] }, { variables: { a: 1 } }, { scene: 'scene.bedtime' },
    { stop: 'done' },
  ])))
})

test('a field named action inside data is not taken for a step', () => {
  assert.ok(checkAutomationConfig(auto([{ action: 'script.turn_on', target: { entity_id: 'script.wake' }, data: { variables: { action: 'wake up' } } }])))
  assert.ok(checkAutomationConfig(auto([{ action: 'light.turn_on', data: { action: 'start' } }])))
})

test('top-level keys: known ones only, one spelling each, no blueprints, no webhook triggers', () => {
  refused(() => checkAutomationConfig(auto([{ action: 'light.turn_on' }], { use_blueprint: { path: 'x.yaml', input: { a: [{ action: 'shell_command.x' }] } } })), /blueprint automations are not allowed/)
  refused(() => checkAutomationConfig({ alias: 'A', triggers: [{ trigger: 'time', at: '07:00' }], actions: [{ action: 'light.turn_on' }], action: [{ action: 'shell_command.x' }] }), /not both/)
  refused(() => checkAutomationConfig({ alias: 'A', trigger: [{ platform: 'time', at: '07:00' }], action: [{ service: 'shell_command.x' }] }), /shell_command/)
  refused(() => checkAutomationConfig(auto([{ action: 'light.turn_on' }], { extra: [{ action: 'shell_command.x' }] })), /unknown automation keys/)
  refused(() => checkAutomationConfig({ alias: 'A', triggers: [{ trigger: 'webhook', webhook_id: 'open', local_only: false }], actions: [{ action: 'light.turn_on' }] }), /webhook/)
  refused(() => checkAutomationConfig(auto([{ wait_for_trigger: [{ platform: 'webhook', webhook_id: 'x' }] }])), /webhook/)
  assert.ok(checkAutomationConfig({ alias: 'A', description: 'd', mode: 'single', trigger: [{ platform: 'time', at: '07:00' }], condition: [], action: [{ service: 'light.turn_on' }], variables: {}, initial_state: true }))
})

test('webhook triggers are refused inside trigger sublists and whatever their spelling', () => {
  const T = (triggers) => ({ alias: 'A', triggers, actions: [{ action: 'light.turn_on' }] })
  refused(() => checkAutomationConfig(T([{ triggers: [{ trigger: 'webhook', webhook_id: 'x' }] }])), /webhook/)
  refused(() => checkAutomationConfig(T([{ triggers: [{ triggers: [{ platform: 'webhook', webhook_id: 'x' }] }] }])), /webhook/)
  refused(() => checkAutomationConfig(auto([{ wait_for_trigger: [{ triggers: [{ trigger: 'webhook', webhook_id: 'x' }] }] }])), /webhook/)
  refused(() => checkAutomationConfig(T([{ trigger: 'Webhook ', webhook_id: 'x' }])), /webhook/)
  refused(() => checkAutomationConfig(T([{ trigger: ['webhook'], webhook_id: 'x' }])), /names its kind/)
  refused(() => checkAutomationConfig(T([{ trigger: 'time', platform: 'webhook', at: '07:00', webhook_id: 'x' }])), /names its kind once/)
  refused(() => checkAutomationConfig(T([{ triggers: [{ trigger: 'time', at: '07:00' }], trigger: 'webhook' }])), /holds only its triggers/)
  assert.ok(checkAutomationConfig(T([{ triggers: [{ trigger: 'time', at: '07:00' }] }])))
})

test('Totem’s alarm automations and helpers are reserved on every generic path', () => {
  refused(() => checkServiceCall({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.totem_alarm_wake' } }), /alarm engine/)
  refused(() => checkServiceCall({ domain: 'automation', service: 'trigger', data: { entity_id: 'automation.totem_alarm_wake' } }), /alarm engine/)
  refused(() => checkServiceCall({ domain: 'input_text', service: 'set_value', target: { entity_id: 'input_text.totem_away_days' }, data: { value: '' } }), /Totem's own helper/)
  // The alarm engine's ring script: by entity, by its own name, by an area, and inside an automation.
  refused(() => checkServiceCall({ domain: 'script', service: 'turn_on', target: { entity_id: 'script.totem_alarm_ring' } }), /ring script/)
  refused(() => checkServiceCall({ domain: 'script', service: 'totem_alarm_ring', data: { alarm_id: 'x' } }), /ring script/)
  refused(() => checkServiceCall({ domain: 'script', service: 'turn_on', target: { area_id: 'bedroom' } }), /must name its entities|must name their entities/)
  refused(() => checkAutomationConfig(auto([{ action: 'script.totem_alarm_ring' }])), /ring script/)
  refused(() => checkAutomationConfig(auto([{ action: 'script.turn_on', target: { entity_id: 'script.totem_alarm_ring' } }])), /ring script/)
  assert.doesNotThrow(() => checkServiceCall({ domain: 'script', service: 'turn_on', target: { entity_id: 'script.wake_up' } }))
  assert.doesNotThrow(() => checkServiceCall({ domain: 'script', service: 'wake_up', data: { minutes: 5 } }), 'a script by its own name takes no target')
  // Nothing reaches them by area or device either: these domains name their entities.
  refused(() => checkServiceCall({ domain: 'automation', service: 'turn_off', target: { area_id: 'bedroom' } }), /must name their entities/)
  refused(() => checkServiceCall({ domain: 'input_text', service: 'set_value', target: { device_id: 'd1' } }), /must name their entities/)
  refused(() => checkServiceCall({ domain: 'automation', service: 'turn_off' }), /must name its entities/)
  assert.ok(checkServiceCall({ domain: 'automation', service: 'reload' }))
  // And not from inside an automation.
  refused(() => checkAutomationConfig(auto([{ action: 'automation.turn_off', target: { entity_id: 'automation.totem_alarm_wake' } }])), /alarm engine/)
  refused(() => checkAutomationConfig(auto([{ action: 'input_text.set_value', entity_id: 'input_text.totem_away_days', data: { value: 'x' } }])), /own helper/)
  refused(() => checkAutomationConfig(auto([{ action: 'automation.turn_off', target: { entity_id: '{{ states.automation | first }}' } }])), /not a plain entity id/)
  // What only HA's registry knows comes from the service's rule.
  const entityRule = (domain, _service, id) => (domain === 'automation' && id === 'automation.wake_up' ? 'reserved by config id' : domain === 'button' && id === 'button.restart' ? 'a config button' : null)
  refused(() => checkServiceCall({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.wake_up' } }, { entityRule }), /reserved by config id/)
  refused(() => checkServiceCall({ domain: 'button', service: 'press', target: { entity_id: 'button.restart' } }, { entityRule }), /config button/)
  refused(() => checkAutomationConfig(auto([{ action: 'button.press', target: { entity_id: 'button.restart' } }]), { entityRule }), /config button/)
  assert.ok(checkServiceCall({ domain: 'button', service: 'press', target: { entity_id: 'button.doorbell' } }, { entityRule }))
})

test('entity_id: all only switches lights, switches and media players on or off', () => {
  assert.ok(checkServiceCall({ domain: 'light', service: 'turn_off', target: { entity_id: 'all' } }))
  assert.ok(checkServiceCall({ domain: 'media_player', service: 'turn_off', target: { entity_id: 'all' } }))
  refused(() => checkServiceCall({ domain: 'button', service: 'press', target: { entity_id: 'all' } }))
  refused(() => checkServiceCall({ domain: 'scene', service: 'turn_on', target: { entity_id: 'all' } }), /entity_id: all/)
  refused(() => checkServiceCall({ domain: 'media_player', service: 'volume_set', target: { entity_id: 'all' }, data: { volume_level: 1 } }), /entity_id: all/)
})

test('loose ends: a non-string domain, light device types, condition shorthand', () => {
  refused(() => checkServiceCall({ domain: ['light'], service: 'turn_on' }), /strings/)
  refused(() => checkServiceCall({ domain: 'light', service: { x: 1 } }), /strings/)
  assert.ok(checkAutomationConfig(auto([{ device_id: 'd1', domain: 'light', entity_id: 'light.lamp', type: 'brightness_increase' }])))
  assert.ok(checkAutomationConfig(auto([{ device_id: 'd1', domain: 'light', entity_id: 'light.lamp', type: 'flash' }])))
  refused(() => checkAutomationConfig(auto([{ device_id: 'd1', domain: 'light', entity_id: 'light.lamp', type: 'set_everything' }])), /device action/)
  assert.ok(checkAutomationConfig(auto([{ and: [{ condition: 'state', entity_id: 'light.lamp', state: 'on' }] }, { action: 'light.turn_off' }])))
  assert.ok(checkAutomationConfig(auto([{ action: 'light.turn_on' }], { conditions: [{ or: [{ condition: 'state', entity_id: 'light.lamp', state: 'on' }] }] })))
  refused(() => checkAutomationConfig(auto([{ not: [{ action: 'shell_command.x' }] }])), /condition cannot/)
})

test('targets are canonical or refused: every spelling HA would fold, in a call and in a step', () => {
  const call = (entity_id, domain = 'automation', service = 'turn_off') => () => checkServiceCall({ domain, service, target: { entity_id } })
  const step = (entity_id, action = 'automation.turn_off') => () => checkAutomationConfig(auto([{ action, target: { entity_id } }]))
  const spellings = ['automation.Wake_Up', 'automation.a,automation.wake', ' automation.wake', 'automation.wake ', 'automation.TOTEM_ALARM_X',
    '0123456789abcdef0123456789abcdef', "{{ 'automation.wake' }}", '{% if 1 %}automation.wake{% endif %}', 'automation.wake\n']
  for (const v of spellings) {
    refused(call(v), /not a plain entity id/)
    refused(step(v), /not a plain entity id/)
  }
  refused(call('input_text.TOTEM_AWAY_DAYS', 'input_text', 'set_value'), /not a plain entity id/)
  for (const v of ['ALL', ' all', 'All', 'all ']) {
    refused(call(v, 'light', 'turn_off'), /not a plain entity id/)
    refused(step(v, 'light.turn_off'), /not a plain entity id/)
  }
  // Any domain, not only the reserved ones: a templated light target is refused too.
  refused(step("{{ 'light.lamp' }}", 'light.turn_on'), /not a plain entity id/)
  refused(() => checkServiceCall({ domain: 'light', service: 'turn_on', target: { area_id: '{{ area }}' } }), /not a plain area id/)
  refused(() => checkServiceCall({ domain: 'light', service: 'turn_on', target: { device_id: 'Hub' } }), /not a plain device id/)
  // Where HA reads targets in a step: its own entity_id, data, target; no data_template, no string data or target.
  refused(() => checkAutomationConfig(auto([{ action: 'automation.turn_off', entity_id: 'automation.harmless', data_template: { area_id: 'bedroom' } }])), /data_template/)
  refused(() => checkAutomationConfig(auto([{ action: 'automation.turn_off', entity_id: 'automation.harmless', data: "{{ {'label_id': 'alarms'} }}" }])), /data must be an object/)
  refused(() => checkAutomationConfig(auto([{ action: 'automation.turn_off', entity_id: 'automation.harmless', target: "{{ {'label_id': 'alarms'} }}" }])), /target must be an object/)
  refused(() => checkAutomationConfig(auto([{ action: 'automation.turn_off', entity_id: 'automation.harmless', label_id: 'alarms' }])), /label_id/)
  refused(() => checkAutomationConfig(auto([{ action: 'automation.turn_off', data: { entity_id: 'automation.totem_alarm_x' } }])), /alarm engine/)
  refused(() => checkServiceCall({ domain: 'light', service: 'turn_on', data: "{{ {'entity_id': 'all'} }}" }), /data must be an object/)
  refused(() => checkServiceCall({ domain: 'light', service: 'turn_on', target: 'light.lamp' }), /target must be an object/)
  // The domain and service are folded once, at the door, and every rule reads that.
  refused(() => checkServiceCall({ domain: ' Automation ', service: 'TURN_OFF', target: { entity_id: 'automation.totem_alarm_x' } }), /alarm engine/)
  refused(() => checkServiceCall({ domain: 'Button', service: 'press', target: { area_id: 'office' } }), /must name their entities/)
  // The canonical body is what goes to HA: exactly the ids checked.
  assert.deepEqual(checkServiceCall({ domain: 'Light', service: 'turn_on', data: { entity_id: 'light.a', brightness: 9 }, target: { entity_id: 'light.b' } }),
    { domain: 'light', service: 'turn_on', body: { brightness: 9, entity_id: ['light.a', 'light.b'] }, targets: { entityIds: ['light.a', 'light.b'], areaIds: [], deviceIds: [], floorIds: [], labelIds: [] } })
  assert.ok(checkServiceCall({ domain: 'light', service: 'turn_off', target: { entity_id: 'all' } }))
  refused(() => checkServiceCall({ domain: 'automation', service: 'trigger', target: { entity_id: 'none' } }), /must name its entities/)
})

test('keys HA would render as templates are refused at any depth, in a call and in a step', () => {
  const step = (extra) => () => checkAutomationConfig(auto([{ action: 'automation.turn_off', entity_id: 'automation.harmless', ...extra }]))
  // A1-A5: a templated key turns into a target after every check.
  refused(step({ data: { "{{ 'entity_id' }}": 'automation.wake_up' } }), /render as a template/)
  refused(() => checkAutomationConfig(auto([{ action: 'automation.turn_off', target: { entity_id: 'automation.harmless' }, data: { "{{ 'area_id' }}": 'bedroom' } }])), /render as a template/)
  refused(() => checkAutomationConfig(auto([{ action: 'input_text.set_value', entity_id: 'input_text.note', data: { value: 'x', "{{ 'entity' ~ '_id' }}": 'input_text.totem_away_days' } }])), /render as a template/)
  refused(() => checkAutomationConfig(auto([{ action: 'button.press', entity_id: 'button.doorbell', data: { "{{ 'entity_id' }}": 'button.hub_restart' } }])), /render as a template/)
  refused(step({ data: { '{%if 1%}label_id{%endif%}': 'alarms' } }), /render as a template/)
  refused(step({ data: { nested: [{ '{# c #}': 1 }] } }), /render as a template/)
  refused(() => checkServiceCall({ domain: 'automation', service: 'turn_off', target: { entity_id: 'automation.harmless' }, data: { "{{ 'entity_id' }}": 'automation.wake_up' } }), /render as a template/)
  refused(() => checkServiceCall({ domain: 'light', service: 'turn_on', target: { "{{ 'area_id' }}": 'x' } }), /render as a template/)
  // Template values are HA's to render (brightness: '{{ 3 }}'), and plain keys pass.
  assert.ok(checkAutomationConfig(auto([{ action: 'light.turn_on', target: { entity_id: 'light.lamp' }, data: { brightness: '{{ 3 }}' } }])))
  // HA's `note` on a step is fine.
  assert.ok(checkAutomationConfig(auto([{ action: 'light.turn_on', target: { entity_id: 'light.lamp' }, note: 'why this runs' }])))
})

test('brown noise by name is never a music search: the local loop only, in a call and in a step', () => {
  const ma = (media_id, more = {}) => ({ domain: 'music_assistant', service: 'play_media', target: { entity_id: 'media_player.bedroom' }, data: { media_id, ...more } })
  const player = (data) => ({ domain: 'media_player', service: 'play_media', target: { entity_id: 'media_player.bedroom' }, data })
  const refused = (e: any) => e.code === 'local_brown_noise' && /script\.totem_brown_noise_on/.test(e.message)
  for (const name of ['brown noise', 'Brown Noise Loop (No Fade)', 'brown_noise', 'Deep_Brown_Noise', 'brown noises', 'Brownian noise', 'brown\u2010noise', 'brown+noise', 'spotify:search:brown%20noise', 'brown.noise', ['jazz', 'brown  noise']]) {
    assert.throws(() => checkServiceCall(ma(name)), refused, String(name))
  }
  assert.throws(() => checkServiceCall(ma('Noise', { artist: 'Brown' })), refused, 'the name split across artist and media_id')
  assert.throws(() => checkServiceCall(ma('Sleep', { album: 'Brown Noise' })), refused, 'the album')
  assert.throws(() => checkServiceCall(player({ media_content_id: 'brown noise', media_content_type: 'music' })), refused)
  assert.throws(() => checkServiceCall(player({ media: { media_content_id: 'Brown Noise', media_content_type: 'music' } })), refused, 'HA\'s nested media form')
  assert.throws(() => checkAutomationConfig(auto([{ action: 'music_assistant.play_media', target: { entity_id: 'media_player.bedroom' }, data: { media_id: 'brown noise' } }])), refused)
  assert.throws(() => checkAutomationConfig(auto([{ action: 'media_player.play_media', target: { entity_id: 'media_player.bedroom' }, data: { media: { media_content_id: 'brown noise', media_content_type: 'music' } } }])), refused)
  // A name that is only another sleep noise is the loop too: there is one noise here.
  for (const name of ['White Noise', 'pink noise', 'background noise', 'Airplane Noise', 'sleep sounds', 'the noise machine', 'white noise for sleep', 'spotify:search:white%20noise', 'White Noise 10 Hours', 'white noise for 8 hours', 'loud white noise', 'airplane cabin noise', "'white noise'", 'I\u2019d like white noise']) {
    assert.throws(() => checkServiceCall(ma(name)), refused, name)
  }
  assert.throws(() => checkServiceCall(player({ media_content_id: 'background noise', media_content_type: 'music' })), refused)
  // Rain and the ocean have loops of their own, named in the refusal.
  for (const [name, script] of [['rain sounds', 'totem_rain_on'], ['Rain Sounds 10 Hours', 'totem_rain_on'], ['ocean waves', 'totem_ocean_on'], ['calming ocean sounds for sleep', 'totem_ocean_on']]) {
    assert.throws(() => checkServiceCall(ma(name)), (e: any) => e.code === 'local_brown_noise' && e.message.includes(`script.${script}`), name)
  }
  for (const name of ['Rain', 'Purple Rain', 'November Rain', 'Ocean Eyes', 'Waves']) assert.equal(checkServiceCall(ma(name)).body.media_id, name)
  assert.equal(checkServiceCall(ma('Rain Sounds', { artist: 'Nature Sounds' })).body.artist, 'Nature Sounds')
  // Music, songs with other noises in the name, a noise asked for with its artist, and the loop by its file still play.
  for (const name of ['Daft Punk', 'Brownstone', 'spotify:playlist:abc', 'Noise Pop', 'Make Some Noise', 'Noises Off', 'Sleep', 'Brown Eyed Girl']) assert.equal(checkServiceCall(ma(name)).body.media_id, name)
  assert.equal(checkServiceCall(ma('White Noise', { artist: 'Disclosure' })).body.artist, 'Disclosure')
  const loop = 'media-source://media_source/local/brown-noise/brown-noise-loop.flac'
  assert.equal(checkServiceCall(player({ media_content_id: loop, media_content_type: 'music' })).body.media_content_id, loop)
  checkAutomationConfig(auto([{ action: 'media_player.play_media', target: { entity_id: 'media_player.bedroom' }, data: { media: { media_content_id: loop, media_content_type: 'music' } } }]))
})
