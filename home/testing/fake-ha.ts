// home/testing/fake-ha.ts — an in-process Home Assistant for every Home test.
//
// A real HTTP server and WebSocket endpoint on 127.0.0.1 (a random port), speaking
// the slice of HA's REST and WebSocket APIs Totem uses, with the shapes HA 2026.10
// answers (checked against a throwaway container with the demo integration). Tests
// never reach the network: point HA_URL at `fake.url` and use `fake.token`.
//
//   const fake = await startFakeHa()               // a bedroom with lights, a scene,
//                                                  // a speaker, a Voice PE, automations
//   fake.addEntity({ entity_id: 'light.hall', state: 'off', area_id: 'hall' })
//   fake.setState('light.bedroom_lamp', 'on', { brightness: 200 })   // fires state_changed
//   fake.fireEvent('totem_alarm_ringing', { alarm_id: 'wake' })        // any event
//   fake.onCommand('usb/scan', (msg) => null)                         // script a WS command
//   fake.offCommand('usb/scan')                                         // back to the built-in
//   fake.onService('tts.speak', (data) => [])                          // script a service
//   fake.dropConnections()                         // every socket closes; clients reconnect
//   fake.rejectAuth = true                         // auth_invalid / 401 from now on
//   fake.authDelayMs = 200                         // hold auth_ok back (a slow handshake)
//   fake.calls, fake.requests, fake.commands       // what Totem asked for
//   fake.firedEvents                               // POST /api/events/<type>, in order
//   fake.onFired((type, data) => {})               // called on each, after it is broadcast
//   fake.timeZone = 'America/Chicago'               // what /api/config reports (default UTC)
//   Admin (home/admin.ts): config entries, the registries' writes, the zha.permit service,
//   config flows over REST, voice pipelines, updates and backups:
//   fake.entries, fake.pipelines, fake.backups       // what HA holds
//   fake.onFlow('met', ({ input, n }) => step)        // script a config flow; n counts its steps
//   fake.joinDevice({ id, name })                     // a Zigbee device pairs (device_registry_updated)
//   fake.permitted                                    // zha.permit (a service) durations, in order
//   fake.discovered, fake.serialPorts                 // config_entries/flow/progress, usb/list_serial_ports
// It answers only WebSocket commands HA 2026.11 has (ha-ws-commands.json, checked by
// home/admin.test.ts), so a test cannot pass against a command HA lacks.
//   fake.coreState = 'STARTING'                     // /api/config's `state` (default RUNNING)
//   Voice test (home/voice-test.ts): assist_pipeline/run over the socket, binary audio,
//   its TTS file at /api/tts_proxy/<token>, the brown noise at /media/local/…:
//   fake.voiceScript = { heard, speech, local, error, stepMs }  // what the next runs do
//   fake.audioFrames                                // [{ handlerId, bytes }] every binary frame
//   fake.vadBytes = 32000                           // speech HA's VAD hears before it ends a vad run
//   fake.refuseNoVad = true                         // an HA whose stt input takes sample_rate only
//   await fake.close()
//
// A scripted command handler returns the result (or a promise of it); throw
// `fakeError(code, message)` for a failed result.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { WebSocketServer } from 'ws'

// Every WebSocket command HA 2026.11.3 registers. The fake refuses any other, scripted ones
// too, so no test can pass against a command HA lacks (it once answered zha/permit).
const HA_COMMANDS = new Set(JSON.parse(readFileSync(new URL('./ha-ws-commands.json', import.meta.url), 'utf8')).commands)

export const FAKE_HA_VERSION = '2026.10.4'

export function fakeError(code, message, translationKey = null) {
  return Object.assign(new Error(message), { haCode: code, ...(translationKey ? { translationKey } : {}) })
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'unnamed'
const iso = () => new Date().toISOString()

/** What a fake HA starts with: plain HA-shaped records, as loose as HA's own JSON. */
export interface FakeHome {
  areas: Record<string, any>[]
  devices: Record<string, any>[]
  entries?: Record<string, any>[]
  entities: Record<string, any>[]
  automations?: Record<string, any>[]
  [key: string]: any
}

/** The default room: what most Home tests want to find. */
export function defaultHome(): FakeHome {
  return {
    areas: [{ area_id: 'bedroom', name: 'Bedroom' }, { area_id: 'kitchen', name: 'Kitchen' }],
    devices: [
      { id: 'dev_voice_pe', name: 'Voice PE', area_id: 'bedroom', config_entries: ['entry_esphome'], primary_config_entry: 'entry_esphome', manufacturer: 'Nabu Casa', model: 'Voice PE', sw_version: '25.10.0' },
      { id: 'dev_hue_lamp', name: 'Hue lamp', area_id: 'bedroom', config_entries: ['entry_zha'], primary_config_entry: 'entry_zha', manufacturer: 'Signify', model: 'LCA001' },
      { id: 'dev_plug', name: 'Fan plug', area_id: 'bedroom', config_entries: ['entry_zha'], primary_config_entry: 'entry_zha', manufacturer: 'IKEA', model: 'TRETAKT' },
    ],
    entries: [
      { entry_id: 'entry_zha', domain: 'zha', title: 'Zigbee', source: 'user', state: 'loaded', disabled_by: null },
      { entry_id: 'entry_esphome', domain: 'esphome', title: 'Voice PE', source: 'zeroconf', state: 'loaded', disabled_by: null },
      { entry_id: 'entry_ma', domain: 'music_assistant', title: 'Music Assistant', source: 'user', state: 'loaded', disabled_by: null },
      { entry_id: 'entry_mobile', domain: 'mobile_app', title: 'Owner phone', source: 'user', state: 'loaded', disabled_by: null },
      { entry_id: 'entry_backup', domain: 'backup', title: 'Backup', source: 'system', state: 'loaded', disabled_by: null },
    ],
    entities: [
      { entity_id: 'light.bedroom_lamp', state: 'off', device_id: 'dev_hue_lamp', attributes: { friendly_name: 'Bedroom lamp', supported_color_modes: ['color_temp', 'hs'], color_mode: null, brightness: null, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6535, supported_features: 4 } },
      { entity_id: 'light.desk_lamp', state: 'on', area_id: 'bedroom', attributes: { friendly_name: 'Desk lamp', supported_color_modes: ['brightness'], color_mode: 'brightness', brightness: 180, supported_features: 0 } },
      { entity_id: 'light.kitchen', state: 'off', area_id: 'kitchen', attributes: { friendly_name: 'Kitchen light', supported_color_modes: ['onoff'], supported_features: 0 } },
      { entity_id: 'switch.fan_plug', state: 'off', device_id: 'dev_plug', attributes: { friendly_name: 'Fan' } },
      { entity_id: 'scene.bedtime', state: 'unknown', area_id: 'bedroom', attributes: { friendly_name: 'Bedtime', entity_id: ['light.bedroom_lamp', 'light.desk_lamp'] } },
      { entity_id: 'media_player.voice_pe', state: 'idle', device_id: 'dev_voice_pe', attributes: { friendly_name: 'Voice PE speaker', volume_level: 0.4, is_volume_muted: false, supported_features: 152461, entity_picture: '/api/media_player_proxy/media_player.voice_pe?token=proxytoken0123456789abcdef0123456789abcdef&cache=1' } },
      { entity_id: 'assist_satellite.voice_pe', state: 'idle', device_id: 'dev_voice_pe', attributes: { friendly_name: 'Voice PE', supported_features: 1 } },
      { entity_id: 'input_text.totem_away_days', state: '', attributes: { friendly_name: 'Totem away days', min: 0, max: 255, pattern: null, mode: 'text' } },
      { entity_id: 'sensor.bedroom_temperature', state: '20.5', area_id: 'bedroom', attributes: { friendly_name: 'Bedroom temperature', unit_of_measurement: '°C', device_class: 'temperature', state_class: 'measurement' } },
    ],
    automations: [
      { id: '1700000000001', alias: 'Morning lights', triggers: [{ trigger: 'time', at: '07:00:00' }], conditions: [], actions: [{ action: 'light.turn_on', target: { entity_id: 'light.bedroom_lamp' } }], mode: 'single' },
      { id: 'totem_alarm_demo', alias: 'Totem alarm demo', triggers: [{ trigger: 'time', at: '06:30:00' }], conditions: [], actions: [{ action: 'script.turn_on', target: { entity_id: 'script.totem_alarm_ring' } }], mode: 'single' },
    ],
  }
}

/**
 * The default room plus what the admin screens read: Music Assistant, a phone (whose
 * entities are location and must stay hidden), firmware updates, a diagnostic sensor.
 */
export function adminHome() {
  const home = defaultHome()
  home.devices.push(
    { id: 'dev_ma', name: 'Music Assistant', area_id: null, entry_type: 'service', config_entries: ['entry_ma'], primary_config_entry: 'entry_ma', sw_version: '2.6.0' },
    { id: 'dev_phone', name: 'Owner phone', area_id: null, config_entries: ['entry_mobile'], primary_config_entry: 'entry_mobile' },
  )
  home.entities.push(
    { entity_id: 'update.voice_pe_firmware', state: 'on', device_id: 'dev_voice_pe', entity_category: 'config', attributes: { friendly_name: 'Voice PE Firmware', title: 'Voice PE', installed_version: '25.10.0', latest_version: '25.11.0' } },
    { entity_id: 'update.example_integration', state: 'on', attributes: { friendly_name: 'Example integration update', title: 'Example integration', installed_version: '1.0.0', latest_version: '1.1.0' } },
    { entity_id: 'device_tracker.owner_phone', state: 'home', device_id: 'dev_phone', platform: 'mobile_app', attributes: { friendly_name: 'Owner phone', latitude: 1.5, longitude: 2.5 } },
    { entity_id: 'sensor.owner_phone_battery', state: '80', device_id: 'dev_phone', platform: 'mobile_app', attributes: { friendly_name: 'Owner phone battery' } },
    { entity_id: 'sensor.voice_pe_wifi_signal', state: '-50', device_id: 'dev_voice_pe', entity_category: 'diagnostic', attributes: { friendly_name: 'Voice PE Wi-Fi signal' } },
  )
  return home
}

export async function startFakeHa({
  token = 'fake-ha-long-lived-token-7f3c9a1d5e8b2046',
  version = FAKE_HA_VERSION,
  home = defaultHome(),
}: { token?: string; version?: string; home?: FakeHome } = {}) {
  const states = new Map()             // entity_id -> HA state object
  const entityRegistry = new Map()     // entity_id -> registry entry
  const areas: Record<string, any>[] = home.areas.map((a) => ({ aliases: [], floor_id: null, icon: null, labels: [], picture: null, ...a }))
  const devices: Record<string, any>[] = home.devices.map((d) => ({ name_by_user: null, manufacturer: null, model: null, disabled_by: null, labels: [], config_entries: [], entry_type: null, sw_version: null, ...d }))
  const entries = (home.entries || []).map((e) => ({ ...e }))
  const automationConfigs = new Map()  // config id -> config
  const scriptConfigs = new Map()
  const commandHandlers = new Map()    // WS type -> fn(msg, socket)
  const serviceHandlers = new Map()    // 'domain.service' -> fn(data)
  const sockets = new Set<any>()       // authenticated sockets
  // Grows below: every helper a test calls is added as a property.
  const fake: Record<string, any> = {
    token, version, states, entityRegistry, areas, devices, entries, automationConfigs, scriptConfigs,
    calls: [],      // { domain, service, data } for every service call, REST or WS
    requests: [],   // { method, path, authorized } for every REST request
    commands: [],   // every WS message after auth, as sent
    firedEvents: [], // { eventType, data } for every POST /api/events/<type>
    rejectAuth: false,
    authDelayMs: 0,
    timeZone: 'UTC',  // what /api/config says
    coreState: 'RUNNING', // and the core's state there
  }

  // ---- states ----------------------------------------------------------------

  function stateObject(entity_id, state, attributes) {
    const t = iso()
    return { entity_id, state: String(state), attributes: { ...attributes }, last_changed: t, last_reported: t, last_updated: t, context: { id: `ctx${Math.random().toString(36).slice(2, 12)}`, parent_id: null, user_id: null } }
  }

  function broadcast(eventType, data) {
    const event = { event_type: eventType, data, origin: 'LOCAL', time_fired: iso(), context: { id: 'ctx', parent_id: null, user_id: null } }
    for (const ws of sockets) {
      for (const [subId, type] of ws.subs) {
        if (type === null || type === eventType) ws.send(JSON.stringify({ id: subId, type: 'event', event }))
      }
    }
  }

  const firedHooks = new Set<(type: string, data: any) => void>()
  fake.onFired = (fn) => { firedHooks.add(fn); return () => firedHooks.delete(fn) }

  /** Fire any HA event to every subscriber. */
  fake.fireEvent = (eventType, data = {}) => broadcast(eventType, data)

  /** Add (or replace) an entity, with registry fields; fires state_changed. */
  fake.addEntity = ({ entity_id, state = 'off', attributes = {}, area_id = null, device_id = null, hidden_by = null, platform = 'fake', entity_category = null, name = null }) => {
    entityRegistry.set(entity_id, { entity_id, area_id, device_id, hidden_by, disabled_by: null, name, original_name: null, platform, entity_category, id: slug(entity_id), unique_id: slug(entity_id), has_entity_name: false, labels: [], options: {} })
    const old = states.get(entity_id) || null
    const next = stateObject(entity_id, state, { friendly_name: entity_id, ...attributes })
    states.set(entity_id, next)
    broadcast('state_changed', { entity_id, old_state: old, new_state: next })
    return next
  }

  /** Change an entity's state (attributes merge); fires state_changed. */
  fake.setState = (entity_id, state, attributes = {}) => {
    const old = states.get(entity_id)
    if (!old) throw new Error(`fake HA: no entity ${entity_id}`)
    const next = stateObject(entity_id, state ?? old.state, { ...old.attributes, ...attributes })
    if (next.state === old.state) next.last_changed = old.last_changed
    states.set(entity_id, next)
    broadcast('state_changed', { entity_id, old_state: old, new_state: next })
    return next
  }

  fake.removeEntity = (entity_id) => {
    const old = states.get(entity_id)
    states.delete(entity_id)
    entityRegistry.delete(entity_id)
    if (old) broadcast('state_changed', { entity_id, old_state: old, new_state: null })
  }

  /** Change a registry entry and say so, as HA does. */
  fake.updateRegistry = (entity_id, changes) => {
    Object.assign(entityRegistry.get(entity_id), changes)
    broadcast('entity_registry_updated', { action: 'update', entity_id, changes })
  }
  fake.addArea = (area) => {
    areas.push({ aliases: [], floor_id: null, icon: null, labels: [], picture: null, ...area })
    broadcast('area_registry_updated', { action: 'create', area_id: area.area_id })
  }

  fake.onCommand = (type, fn) => { commandHandlers.set(type, fn) }
  fake.offCommand = (type) => { commandHandlers.delete(type) }
  fake.onService = (name, fn) => { serviceHandlers.set(name, fn) }
  fake.heard = []

  // ---- automations and scripts --------------------------------------------------

  function writeAutomation(id, config) {
    automationConfigs.set(id, { ...config, id })
    const existing = [...states.values()].find((s) => s.entity_id.startsWith('automation.') && s.attributes.id === id)
    const entityId = existing?.entity_id || `automation.${slug(config.alias || id)}`
    const old = states.get(entityId)
    fake.addEntity({
      entity_id: entityId,
      state: old?.state || 'on',
      attributes: { id, last_triggered: old?.attributes.last_triggered ?? null, mode: config.mode || 'single', current: 0, friendly_name: config.alias || id },
    })
  }
  for (const a of home.automations || []) writeAutomation(a.id, a)

  function writeScript(id, config) {
    scriptConfigs.set(id, config)
    const entityId = `script.${id}`
    fake.addEntity({ entity_id: entityId, state: 'off', attributes: { last_triggered: null, mode: config.mode || 'single', current: 0, friendly_name: config.alias || id } })
  }

  // ---- services --------------------------------------------------------------------

  const targets = (data) => {
    const ids = data.entity_id
    return Array.isArray(ids) ? ids : ids ? [ids] : []
  }

  function builtinService(domain, service, data) {
    const changed = []
    const set = (id, state, attrs?) => { if (states.has(id)) changed.push(fake.setState(id, state, attrs)) }
    const ids = targets(data)
    if (['light', 'switch', 'input_boolean', 'automation', 'script', 'fan'].includes(domain) && ['turn_on', 'turn_off', 'toggle'].includes(service)) {
      for (const id of ids) {
        const cur = states.get(id)?.state
        const on = service === 'toggle' ? cur !== 'on' : service === 'turn_on'
        const attrs = domain === 'light' ? (on ? { brightness: data.brightness ?? states.get(id)?.attributes.brightness ?? 255 } : { brightness: null }) : {}
        set(id, on ? 'on' : 'off', attrs)
      }
      return changed
    }
    if (domain === 'automation' && service === 'trigger') {
      for (const id of ids) set(id, states.get(id)?.state, { last_triggered: iso() })
      return changed
    }
    if (domain === 'automation' && service === 'reload') return changed
    if (domain === 'button' && service === 'press') {
      for (const id of ids) set(id, iso())
      return changed
    }
    if (domain === 'scene' && service === 'turn_on') {
      for (const id of ids) set(id, iso())
      return changed
    }
    if (domain === 'media_player') {
      for (const id of ids) {
        if (service === 'volume_set') set(id, undefined, { volume_level: data.volume_level })
        else if (service === 'volume_mute') set(id, undefined, { is_volume_muted: Boolean(data.is_volume_muted) })
        else if (service === 'media_play') set(id, 'playing')
        else if (service === 'media_pause') set(id, 'paused')
        else if (service === 'media_stop') set(id, 'idle')
        else return null
      }
      return changed
    }
    if (domain === 'input_text' && service === 'set_value') {
      for (const id of ids) set(id, String(data.value ?? ''))
      return changed
    }
    // A voice satellite speaks, or speaks and listens. ask_question answers what the next
    // entry of `fake.heard` says (a sentence, or { id, sentence }); '' when it is empty,
    // and null fails as HA does when it heard nothing (translation_key no_answer).
    if (domain === 'assist_satellite' && (service === 'announce' || service === 'start_conversation')) return []
    if (domain === 'assist_satellite' && service === 'ask_question') {
      const next = fake.heard.length ? fake.heard.shift() : ''
      // HA 2026.11 (websocket_api connection.py): a HomeAssistantError keeps its translation key.
      if (next === null) throw fakeError('home_assistant_error', 'No answer was heard', 'no_answer')
      const answer = typeof next === 'string' ? { id: null, sentence: next } : next
      return Object.fromEntries(ids.map((id) => [id, { id: answer.id ?? null, sentence: answer.sentence ?? '', slots: {} }]))
    }
    if (domain === 'music_assistant' && service === 'play_media') return []
    if (domain === 'homeassistant' && service === 'restart') return []
    // ZHA's permit is a service (zha.permit), registered once the ZHA integration is set up
    // (async_setup); with no running gateway HA refuses the call ("No gateway object exists").
    if (domain === 'zha' && service === 'permit' && entries.some((e) => e.domain === 'zha')) {
      if (!entries.some((e) => e.domain === 'zha' && e.state === 'loaded')) throw new Error('No gateway object exists')
      fake.permitted.push(data.duration)
      return []
    }
    return null
  }

  async function runService(domain, service, data) {
    fake.calls.push({ domain, service, data })
    const scripted = serviceHandlers.get(`${domain}.${service}`)
    if (scripted) return (await scripted(data)) ?? []
    const out = builtinService(domain, service, data)
    if (out === null) throw fakeError('service_not_found', `Action ${domain}.${service} not found.`)
    return out
  }


  // ---- admin (home/admin.ts) --------------------------------------------------------

  fake.permitted = []   // zha.permit durations, in order
  fake.discovered = []  // config_entries/flow/progress: flows HA started itself
  fake.serialPorts = [] // usb/list_serial_ports
  fake.pipelines = [
    { id: 'pl_totem', name: 'Totem', language: 'en', conversation_engine: 'conversation.totem', conversation_language: 'en', stt_engine: 'stt.whisper', stt_language: 'en', tts_engine: 'tts.piper', tts_language: 'en_US', tts_voice: 'en_US-lessac-medium', wake_word_entity: null, wake_word_id: null, prefer_local_intents: true },
    { id: 'pl_local', name: 'Local only', language: 'en', conversation_engine: 'conversation.home_assistant', conversation_language: 'en', stt_engine: 'stt.speech_to_phrase', stt_language: 'en', tts_engine: 'tts.piper', tts_language: 'en_US', tts_voice: 'en_US-lessac-medium', wake_word_entity: null, wake_word_id: null, prefer_local_intents: false },
  ]
  fake.preferredPipeline = 'pl_totem'
  fake.voiceScript = { heard: 'turn off the lights', speech: 'Turned off the lights.', local: true, error: null, stepMs: 0 }
  fake.audioFrames = []
  fake.vadBytes = 32000
  fake.wakeBytes = 6400
  fake.ttsAudio = Buffer.from('ID3fake-mp3-answer')
  fake.noiseAudio = Buffer.from('fLaCfake-brown-noise')
  fake.backups = []
  fake.backupConfig = { create_backup: { agent_ids: [] } }
  fake.flowHandlers = ['met', 'hue', 'spotify', 'zha']
  fake.descriptions = {
    core: {
      integration: {
        met: { name: 'Meteorologisk institutt (Met.no)', config_flow: true },
        philips: { name: 'Philips', integrations: { hue: { name: 'Philips Hue', config_flow: true } } },
        spotify: { name: 'Spotify', config_flow: true },
        zha: { name: 'Zigbee Home Automation', config_flow: true },
      },
      helper: {},
      translated_name: [],
    },
    custom: {},
  }
  fake.translations = {
    'component.met.config.step.user.title': 'Location',
    'component.met.config.step.user.data.location': 'Location',
    'component.met.config.step.user.data.elevation': 'Elevation',
    'component.met.config.error.already_configured': 'Service is already configured',
    'component.homeassistant.config.abort.missing_credentials': 'The integration requires application credentials.',
  }
  const flows = new Map() // flow_id -> { handler, n, last }
  const flowScripts = new Map()
  let flowCounter = 0
  fake.flows = flows
  fake.onFlow = (handler, fn) => { flowScripts.set(handler, fn) }
  // Met.no's real flow (recorded from HA 2026.11): one form, then the entry.
  flowScripts.set('met', ({ input, n }) => n > 0 && Math.abs(Number(input?.location?.latitude)) > 90
    ? fake.refuseStep({ base: ["invalid latitude at 'location.latitude'"] })
    : n > 0 && typeof input?.elevation !== 'number'
      ? fake.refuseStep({ elevation: 'expected float' })
      : n === 0
    ? { type: 'form', step_id: 'user', data_schema: [{ selector: { location: { radius: false } }, name: 'location', description: { suggested_value: { latitude: 0, longitude: 0 } }, required: true }, { selector: { number: { mode: 'box', unit_of_measurement: 'm', step: 1 } }, name: 'elevation', description: { suggested_value: 0 }, required: true }], errors: {}, description_placeholders: null, last_step: null, preview: null }
    : { type: 'create_entry', title: `Met.no (${input?.location?.latitude}, ${input?.location?.longitude})`, result: { entry_id: 'entry_met', domain: 'met', title: 'Met.no', state: 'loaded' } })

  /** A step HA refuses, in HA 2026.11's shape: `{ errors: { field: "…" } }` or `{ errors: { base: ["… at 'path'"] } }`. */
  fake.refuseStep = (errors) => ({ refused: 400, errors })

  function runFlow(flowId, input) {
    const flow = flows.get(flowId)
    const script = flowScripts.get(flow.handler)
    const answer = script ? script({ input, n: flow.n, flowId }) : { type: 'abort', reason: 'not_implemented' }
    // Refused input leaves the flow where it was, as HA does.
    if (answer?.refused) return { status: answer.refused, body: { errors: answer.errors } }
    const step = { flow_id: flowId, handler: flow.handler, ...answer }
    flow.n += 1
    flow.last = step
    if (step.type === 'create_entry' || step.type === 'abort') flows.delete(flowId)
    if (step.type === 'create_entry' && step.result) entries.push({ disabled_by: null, source: 'user', ...step.result })
    return { status: 200, body: step }
  }

  /** A Zigbee device pairs: it joins the registry, as ZHA adds it. */
  fake.joinDevice = ({ id, name = 'New device', manufacturer = null, model = null }: { id?: string; name?: string; manufacturer?: string | null; model?: string | null } = {}) => {
    const device = { name_by_user: null, manufacturer, model, disabled_by: null, labels: [], config_entries: ['entry_zha'], primary_config_entry: 'entry_zha', entry_type: null, sw_version: null, area_id: null, id, name }
    devices.push(device)
    broadcast('device_registry_updated', { action: 'create', device_id: id })
    return device
  }

  const adminCommands = {
    'config_entries/get': () => entries,
    'config/area_registry/create': (msg) => {
      const area_id = slug(msg.name)
      if (areas.some((a) => a.area_id === area_id || a.name === msg.name)) throw fakeError('invalid_info', `The name ${msg.name} (${area_id}) is already in use`)
      const area = { aliases: [], floor_id: null, icon: null, labels: [], picture: null, area_id, name: msg.name }
      areas.push(area)
      broadcast('area_registry_updated', { action: 'create', area_id })
      return area
    },
    'config/area_registry/update': (msg) => {
      const area = areas.find((a) => a.area_id === msg.area_id)
      if (!area) throw fakeError('not_found', 'Area ID doesn\'t exist')
      if (msg.name !== undefined) area.name = msg.name
      broadcast('area_registry_updated', { action: 'update', area_id: area.area_id })
      return area
    },
    'config/area_registry/delete': (msg) => {
      const i = areas.findIndex((a) => a.area_id === msg.area_id)
      if (i < 0) throw fakeError('not_found', 'Area ID doesn\'t exist')
      areas.splice(i, 1)
      broadcast('area_registry_updated', { action: 'remove', area_id: msg.area_id })
      return 'success'
    },
    'config/device_registry/update': (msg) => {
      const device = devices.find((d) => d.id === msg.device_id)
      if (!device) throw fakeError('not_found', 'Device not found')
      for (const key of ['area_id', 'name_by_user']) if (key in msg) device[key] = msg[key]
      broadcast('device_registry_updated', { action: 'update', device_id: device.id })
      return device
    },
    'config/entity_registry/update': (msg) => {
      const entry = entityRegistry.get(msg.entity_id)
      if (!entry) throw fakeError('not_found', 'Entity not found')
      for (const key of ['area_id', 'name']) if (key in msg) entry[key] = msg[key]
      broadcast('entity_registry_updated', { action: 'update', entity_id: msg.entity_id, changes: {} })
      return { entity_entry: entry }
    },
    'config_entries/flow/progress': () => fake.discovered,
    'usb/list_serial_ports': () => fake.serialPorts,
    'integration/descriptions': () => fake.descriptions,
    'frontend/get_translations': (msg) => {
      const domains = [].concat(msg.integration || [])
      const resources = {}
      for (const [k, v] of Object.entries(fake.translations)) {
        if (domains.some((d) => k.startsWith(`component.${d}.${msg.category}.`))) resources[k] = v
      }
      return { resources }
    },
    'assist_pipeline/pipeline/list': () => ({ pipelines: fake.pipelines, preferred_pipeline: fake.preferredPipeline }),
    'assist_pipeline/pipeline/update': (msg) => {
      const i = fake.pipelines.findIndex((p) => p.id === msg.pipeline_id)
      if (i < 0) throw fakeError('not_found', `Unable to find pipeline_id ${msg.pipeline_id}`)
      const { id: _id, type: _type, pipeline_id, ...fields } = msg
      const required = ['conversation_engine', 'conversation_language', 'language', 'name', 'stt_engine', 'stt_language', 'tts_engine', 'tts_language', 'tts_voice', 'wake_word_entity', 'wake_word_id']
      const lacking = required.find((k) => !(k in fields))
      if (lacking) throw fakeError('invalid_format', `required key not provided @ data['${lacking}']`)
      fake.pipelines[i] = { ...fields, id: pipeline_id }
      return fake.pipelines[i]
    },
    'media_source/resolve_media': (msg) => {
      if (msg.media_content_id !== 'media-source://media_source/local/brown-noise/brown-noise-loop.flac') throw fakeError('resolve_media_failed', 'Unknown media')
      return { url: '/media/local/brown-noise/brown-noise-loop.flac?authSig=fakesig.abc', mime_type: 'audio/flac' }
    },
    'conversation/agent/list': () => ({ agents: [{ id: 'conversation.home_assistant', name: 'Home Assistant', supported_languages: ['en'] }, { id: 'conversation.totem', name: 'Totem', supported_languages: '*' }] }),
    'stt/engine/list': () => ({ providers: [{ engine_id: 'stt.whisper', supported_languages: ['en'] }, { engine_id: 'stt.speech_to_phrase', supported_languages: ['en'] }] }),
    'tts/engine/list': () => ({ providers: [{ engine_id: 'tts.piper', supported_languages: ['en_US', 'en_GB'] }] }),
    'tts/engine/voices': (msg) => ({ voices: msg.engine_id === 'tts.piper' ? [{ voice_id: 'en_US-lessac-medium', name: 'lessac (medium)' }, { voice_id: 'en_US-amy-medium', name: 'amy (medium)' }, { voice_id: 'en_GB-alan-medium', name: 'alan (medium)' }] : null }),
    'backup/info': () => ({ agent_errors: {}, backups: fake.backups, last_attempted_automatic_backup: null, last_completed_automatic_backup: null, last_action_event: null, next_automatic_backup: null, next_automatic_backup_additional: false, state: 'idle' }),
    'backup/config/info': () => ({ config: fake.backupConfig }),
    'backup/generate': (msg) => {
      const backup_id = `b${fake.backups.length + 1}`
      fake.backups.push({ backup_id, date: iso(), name: msg.name || 'Backup', agents: Object.fromEntries((msg.agent_ids || []).map((a) => [a, { protected: false, size: 51200 }])), failed_agent_ids: [] })
      return { backup_job_id: `job_${backup_id}` }
    },
    'backup/generate_with_automatic_settings': () => {
      const backup_id = `b${fake.backups.length + 1}`
      fake.backups.push({ backup_id, date: iso(), name: 'Automatic backup', agents: Object.fromEntries(fake.backupConfig.create_backup.agent_ids.map((a) => [a, { protected: true, size: 61440 }])), failed_agent_ids: [] })
      return { backup_job_id: `job_${backup_id}` }
    },
  }

  // ---- REST --------------------------------------------------------------------------

  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname
    const authorized = !fake.rejectAuth && req.headers.authorization === `Bearer ${token}`
    fake.requests.push({ method: req.method, path, authorized })
    const text = (status, body) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }); res.end(body) }
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.method === 'GET' && path === '/media/local/brown-noise/brown-noise-loop.flac') {
      // Signed by its authSig, as HA's media view is.
      if (new URL(req.url, 'http://x').searchParams.get('authSig') !== 'fakesig.abc') return text(401, '401: Unauthorized')
      res.writeHead(200, { 'content-type': 'audio/flac', 'content-length': String(fake.noiseAudio.length) })
      return res.end(fake.noiseAudio)
    }
    if (!path.startsWith('/api/') && path !== '/api') return text(404, '404: Not Found')
    // tts_proxy takes no token in HA (the token is in the file's name).
    if (req.method === 'GET' && /^\/api\/tts_proxy\/[A-Za-z0-9_.-]+$/.test(path)) {
      if (!fake.ttsTokens.has(path.split('/').pop())) return text(404, '404: Not Found')
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': String(fake.ttsAudio.length) })
      return res.end(fake.ttsAudio)
    }
    if (!authorized) return text(401, '401: Unauthorized')
    const chunks = []
    for await (const c of req) chunks.push(c)
    let body: any = {}
    if (chunks.length) {
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return json(400, { message: 'Invalid JSON specified.' }) }
    }
    try {
      if (req.method === 'GET' && path === '/api/') return json(200, { message: 'API running.' })
      if (req.method === 'GET' && path === '/api/config') return json(200, { version, location_name: 'Home', time_zone: fake.timeZone, state: fake.coreState, unit_system: {}, components: [] })
      if (req.method === 'GET' && path === '/api/states') return json(200, [...states.values()])
      let m = path.match(/^\/api\/states\/([^/]+)$/)
      if (req.method === 'GET' && m) return states.has(m[1]) ? json(200, states.get(m[1])) : json(404, { message: 'Entity not found.' })
      m = path.match(/^\/api\/services\/([^/]+)\/([^/]+)$/)
      if (req.method === 'POST' && m) {
        try { return json(200, await runService(m[1], m[2], body)) } catch (e) {
          if (e.haCode === 'service_not_found') return text(400, '400: Bad Request')
          return json(400, { message: e.message })
        }
      }
      if (path === '/api/config/config_entries/flow_handlers' && req.method === 'GET') return json(200, fake.flowHandlers)
      if (path === '/api/config/config_entries/flow' && req.method === 'POST') {
        // HA starts any handler it has, custom ones included (flow_handlers lists only core).
    const custom = Object.entries(fake.descriptions.custom?.integration || {}).filter(([, e]: [string, any]) => e?.config_flow).map(([d]) => d)
    if (!fake.flowHandlers.includes(body.handler) && !custom.includes(body.handler)) return json(400, { message: 'Invalid handler specified' })
        const flowId = `01FLOW${String(++flowCounter).padStart(4, '0')}`
        flows.set(flowId, { handler: body.handler, n: 0, last: null })
        const out = runFlow(flowId, null)
        return json(out.status, out.body)
      }
      m = path.match(/^\/api\/config\/config_entries\/flow\/([^/]+)$/)
      if (m) {
        const flow = flows.get(m[1])
        if (!flow) return json(404, { message: 'Invalid flow specified' })
        if (req.method === 'GET') return json(200, flow.last)
        if (req.method === 'DELETE') { flows.delete(m[1]); return json(200, { message: 'Flow aborted' }) }
        if (req.method === 'POST') { const out = runFlow(m[1], body); return json(out.status, out.body) }
      }
      // Fire an event, as HA's REST API does (the alarm engine's snooze and dismiss).
      m = path.match(/^\/api\/events\/([^/]+)$/)
      if (req.method === 'POST' && m) {
        fake.firedEvents.push({ eventType: m[1], data: body })
        broadcast(m[1], body)
        for (const fn of firedHooks) fn(m[1], body)
        return json(200, { message: `Event ${m[1]} fired.` })
      }
      m = path.match(/^\/api\/config\/(automation|script)\/config\/([^/]+)$/)
      if (m) {
        const [, kind, id] = m
        const store = kind === 'automation' ? automationConfigs : scriptConfigs
        if (req.method === 'GET') return store.has(id) ? json(200, store.get(id)) : json(404, { message: 'Resource not found' })
        if (req.method === 'DELETE') {
          if (!store.has(id)) return json(404, { message: 'Resource not found' })
          store.delete(id)
          const entity = kind === 'automation'
            ? [...states.values()].find((s) => s.entity_id.startsWith('automation.') && s.attributes.id === id)?.entity_id
            : `script.${id}`
          if (entity) fake.removeEntity(entity)
          return json(200, { result: 'ok' })
        }
        if (req.method === 'POST') {
          if (kind === 'automation') {
            const triggers = body.triggers ?? body.trigger
            if (!Array.isArray(triggers) || !triggers.length) return json(400, { message: "Message malformed: required key not provided @ data['triggers']" })
            const bad = triggers.find((t) => !['time', 'state', 'event', 'sun', 'numeric_state', 'homeassistant', 'template', 'time_pattern'].includes(t?.trigger ?? t?.platform))
            if (bad) return json(400, { message: `Message malformed: Invalid trigger '${bad.trigger ?? bad.platform}' specified` })
            writeAutomation(id, body)
          } else {
            writeScript(id, body)
          }
          return json(200, { result: 'ok' })
        }
      }
      return text(404, '404: Not Found')
    } catch (e) {
      return json(500, { message: String(e?.message || e) })
    }
  })

  // ---- WebSocket -----------------------------------------------------------------------

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://x').pathname !== '/api/websocket') return socket.destroy()
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws))
  })

  const registryList = {
    'config/area_registry/list': () => areas,
    'config/device_registry/list': () => devices,
    'config/entity_registry/list': () => [...entityRegistry.values()],
  }

  wss.on('connection', (ws) => {
    ws.subs = new Map() // subscription id -> event type (null: all)
    ws.runs = new Map() // run command id -> pipeline run (assist_pipeline/run)
    ws.binary = new Map() // binary handler id -> run
    let authed = false
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: version }))
    ws.on('close', () => sockets.delete(ws))
    ws.on('message', async (raw, isBinary) => {
      if (isBinary) {
        if (!authed) return ws.close()
        const bytes = Buffer.from(raw)
        fake.audioFrames.push({ handlerId: bytes[0], bytes: bytes.length - 1 })
        ws.binary.get(bytes[0])?.audio(bytes.subarray(1))
        return
      }
      let msg
      try { msg = JSON.parse(String(raw)) } catch { return }
      if (!authed) {
        if (msg.type !== 'auth') return ws.close()
        if (fake.rejectAuth || msg.access_token !== token) {
          ws.send(JSON.stringify({ type: 'auth_invalid', message: 'Invalid access token or password' }))
          return ws.close()
        }
        if (fake.authDelayMs) await new Promise((resolve) => setTimeout(resolve, fake.authDelayMs))
        if (ws.readyState !== ws.OPEN) return
        authed = true
        sockets.add(ws)
        return ws.send(JSON.stringify({ type: 'auth_ok', ha_version: version }))
      }
      fake.commands.push(msg)
      const result = (value) => ws.send(JSON.stringify({ id: msg.id, type: 'result', success: true, result: value ?? null }))
      const failure = (code, message, translationKey = null) => ws.send(JSON.stringify({ id: msg.id, type: 'result', success: false, error: { code, message, ...(translationKey ? { translation_key: translationKey, translation_domain: 'assist_satellite' } : {}) } }))
      try {
        if (msg.type !== 'ping' && !HA_COMMANDS.has(msg.type)) return failure('unknown_command', 'Unknown command.')
        if (commandHandlers.has(msg.type)) return result(await commandHandlers.get(msg.type)(msg, ws))
        if (msg.type === 'ping') return ws.send(JSON.stringify({ id: msg.id, type: 'pong' }))
        if (msg.type === 'get_states') return result([...states.values()])
        if (msg.type === 'get_config') return result({ version })
        if (registryList[msg.type]) return result(registryList[msg.type]())
        if (adminCommands[msg.type]) return result(await adminCommands[msg.type](msg))
        if (msg.type === 'subscribe_events') {
          ws.subs.set(msg.id, msg.event_type ?? null)
          return result(null)
        }
        if (msg.type === 'assist_pipeline/run') return startRun(ws, msg, result, failure)
        if (msg.type === 'unsubscribe_events') {
          const run = ws.runs.get(msg.subscription)
          if (run) { run.cancel(); return result(null) }
          if (!ws.subs.delete(msg.subscription)) return failure('not_found', 'Subscription not found.')
          return result(null)
        }
        if (msg.type === 'call_service') {
          const data = { ...(msg.service_data || {}), ...(msg.target || {}) }
          return result({ context: { id: 'ctx' }, response: await runService(msg.domain, msg.service, data) })
        }
        return failure('unknown_command', 'Unknown command.')
      } catch (e) {
        return failure(e.haCode || 'home_assistant_error', e.message, e.translationKey || null)
      }
    })
  })

  // ---- assist_pipeline/run, as HA 2026.11 runs it -----------------------------------

  fake.ttsTokens = new Set()
  let handlerCounter = 0
  // HA's timestamps: microseconds and an offset.
  const haStamp = () => `${new Date().toISOString().slice(0, -1)}417+00:00`
  function startRun(ws, msg, result, failure) {
    const pipeline = fake.pipelines.find((p) => p.id === (msg.pipeline || fake.preferredPipeline))
    if (!pipeline) return failure('pipeline-not-found', `Pipeline ${msg.pipeline} not found`)
    if (!['wake_word', 'stt'].includes(msg.start_stage) || msg.end_stage !== 'tts') return failure('invalid_format', 'stages')
    if (typeof msg.input?.sample_rate !== 'number') return failure('invalid_format', "required key not provided @ data['input']['sample_rate']")
    // An HA whose stt input schema is { sample_rate } alone (fake.refuseNoVad).
    if (fake.refuseNoVad && msg.start_stage === 'stt' && 'no_vad' in msg.input) return failure('invalid_format', "extra keys not allowed @ data['input']['no_vad']")
    if (msg.start_stage === 'wake_word' && !pipeline.wake_word_entity) return failure('wake-engine-missing', 'No wake word engine')
    const script = typeof fake.voiceScript === 'function' ? fake.voiceScript(msg) : fake.voiceScript
    const handlerId = (handlerCounter = handlerCounter % 255 + 1)
    let stage = msg.start_stage === 'wake_word' ? 'wake' : 'stt'
    let heardBytes = 0
    let over = false
    const event = (type, data = null) => { if (!over && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ id: msg.id, type: 'event', event: { type, data, timestamp: haStamp() } })) }
    const pause = () => new Promise((r) => setTimeout(r, script.stepMs || 0))
    const run: { cancel(): void; audio(bytes: any): void; vadStarted?: boolean } = {
      cancel() { over = true; ws.runs.delete(msg.id); ws.binary.delete(handlerId) },
      audio(bytes) {
        if (over) return
        if (!bytes.length) { if (stage === 'stt' || stage === 'wake') answer(); return }
        heardBytes += bytes.length
        if (stage === 'wake' && heardBytes >= fake.wakeBytes) {
          stage = 'stt'
          heardBytes = 0
          event('wake_word-end', { wake_word_output: { wake_word_id: 'hey_totem', wake_word_phrase: 'Hey Totem', timestamp: 1200 } })
          event('stt-start', { engine: pipeline.stt_engine, metadata: { language: 'en', format: 'wav', codec: 'pcm', bit_rate: 16, sample_rate: msg.input.sample_rate, channel: 1 } })
          return
        }
        if (stage === 'stt' && !msg.input.no_vad) {
          if (!run.vadStarted && heardBytes >= 3200) { run.vadStarted = true; event('stt-vad-start', { timestamp: 200 }) }
          if (heardBytes >= fake.vadBytes) { event('stt-vad-end', { timestamp: 1000 }); answer() }
        }
      },
    }
    async function answer() {
      if (stage === 'answering') return
      stage = 'answering'
      ws.binary.delete(handlerId)
      await pause()
      if (script.error) { event('error', script.error); event('run-end'); return run.cancel() }
      event('stt-end', { stt_output: { text: script.heard } })
      event('intent-start', { engine: pipeline.conversation_engine, language: 'en', intent_input: script.heard, conversation_id: msg.conversation_id ?? null, device_id: null, prefer_local_intents: pipeline.prefer_local_intents })
      await pause()
      event('intent-end', { processed_locally: Boolean(script.local), intent_output: { response: { speech: { plain: { speech: script.speech, extra_data: null } }, card: {}, language: 'en', response_type: 'action_done', data: { targets: [], success: [], failed: [] } }, conversation_id: '01JVOICETESTCONVERSATION', continue_conversation: false } })
      const token = `tok${handlerId}x${Math.random().toString(36).slice(2, 8)}.mp3`
      fake.ttsTokens.add(token)
      event('tts-start', { engine: pipeline.tts_engine, language: 'en_US', voice: pipeline.tts_voice, tts_input: script.speech, acknowledge_override: false })
      await pause()
      event('tts-end', { tts_output: { media_id: `media-source://tts/-stream-/${token}`, token, url: `/api/tts_proxy/${token}`, mime_type: 'audio/mpeg' } })
      event('run-end')
      run.cancel()
    }
    ws.runs.set(msg.id, run)
    ws.binary.set(handlerId, run)
    // HA confirms the subscription first, then streams the run's events on its id.
    result(null)
    event('run-start', { pipeline: pipeline.id, language: 'en', conversation_id: msg.conversation_id ?? '01JVOICETESTCONVERSATION', runner_data: { stt_binary_handler_id: handlerId, timeout: msg.timeout ?? 300 }, tts_output: null })
    if (stage === 'wake') event('wake_word-start', { entity_id: pipeline.wake_word_entity, metadata: { format: 'wav', codec: 'pcm', bit_rate: 16, sample_rate: 16000, channel: 1 }, timeout: msg.input.timeout ?? 3 })
    else event('stt-start', { engine: pipeline.stt_engine, metadata: { language: 'en', format: 'wav', codec: 'pcm', bit_rate: 16, sample_rate: msg.input.sample_rate, channel: 1 } })
    return undefined
  }

  for (const e of home.entities) fake.addEntity(e)

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.port = (server.address() as AddressInfo).port

  /** Close every client socket, as HA does on a restart. Clients should reconnect. */
  fake.dropConnections = () => {
    for (const ws of [...wss.clients]) ws.terminate()
    sockets.clear()
  }
  /** Authenticated sockets open now. */
  fake.connections = () => sockets.size
  /** Subscriptions across every socket: [{ id, eventType }]. */
  fake.subscriptions = () => [...sockets].flatMap((ws) => [...ws.subs].map(([id, eventType]) => ({ id, eventType })))

  fake.close = () => new Promise<void>((resolve) => {
    for (const ws of [...wss.clients]) ws.terminate()
    wss.close()
    server.closeAllConnections?.()
    server.close(() => resolve())
  })

  return fake
}

/** Resolves once `check()` is truthy, polling; rejects after `timeoutMs`. */
export async function waitFor(check, { timeoutMs = 3000, everyMs = 10, what = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, everyMs))
  }
}
