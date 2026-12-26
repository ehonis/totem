// home/service.ts — Home Assistant as Totem sees it: one live snapshot.
//
// States come from `get_states` and stay current through `state_changed`; areas,
// devices and entity registry entries from the registries, read again when HA
// says one changed. Every surface (the Home tab, the app, agents) reads the same
// snapshot (docs/home-design.md §3; the TypeScript is web/src/home/types.ts).
//
// Attributes are passed through a per-domain allowlist: HA's attributes include
// things like a media player's `entity_picture`, whose URL carries an access
// token, and nothing that is not listed leaves this module. Where people are
// never leaves it either: person, device_tracker and zone entities, and sensors
// that report a location, are left out of the snapshot, the events and every read
// (docs/home-design.md §3).
//
// Every write (a service call, an automation written, deleted, run, switched) is
// audited here once it is done, with the actor and channel the adapter passes.
import { HomeError } from './client.ts'
import { ALARM_ID_PREFIX, AUTOMATION_ID, checkAutomationConfig, checkServiceCall } from './allowlist.ts'
import { BROWN_NOISE_NAME } from './alarms/spec.ts'
import { playingLoop } from './brown-noise.ts'

// Domains whose rules read HA's registry and states (entityRule).
const REGISTRY_CHECKED = new Set(['automation', 'input_text', 'button'])
const LOCATION_DOMAINS = new Set(['person', 'device_tracker', 'zone', 'proximity'])
// Integrations whose entities are about where a person or their phone is: every
// entity they make is hidden, whatever it is called (a phone's Wi-Fi name, its
// distance from home, a renamed geocoded sensor).
export const LOCATION_PLATFORMS = new Set(['mobile_app', 'owntracks', 'gpslogger', 'life360', 'google_maps', 'proximity', 'icloud', 'tile',
  // Travel times are routes from where someone is.
  'waze_travel_time', 'google_travel_time', 'here_travel_time'])
// Words for a second layer, narrow enough to leave ordinary devices alone (a Wi-Fi
// plug, a distance sensor on a garage door): the platform layer is the main guard.
const LOCATION_WORDS = /geocod|latitude|longitude|location|gps|coordinates|distance_to|direction_of_travel|ssid|wifi_connection/i
// A state that is itself a coordinate pair ("37.4,-122.1").
const COORDINATES = /^\s*-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+\s*$/

/** Whether a state says where someone or something is: by its integration first, its words second. */
export function isLocation(s, reg = null) {
  const id = String(s?.entity_id || '')
  if (LOCATION_DOMAINS.has(id.split('.')[0])) return true
  if (reg?.platform && LOCATION_PLATFORMS.has(reg.platform)) return true
  const a = s?.attributes || {}
  if (COORDINATES.test(String(s?.state ?? ''))) return true
  if (Object.keys(a).some((k) => LOCATION_WORDS.test(k))) return true
  return LOCATION_WORDS.test(id) || LOCATION_WORDS.test(String(a.friendly_name || '')) || LOCATION_WORDS.test(String(a.device_class || ''))
}

const COMMON_ATTRS = ['icon', 'device_class', 'unit_of_measurement']
export const DOMAIN_ATTRS = Object.freeze({
  light: ['brightness', 'color_mode', 'supported_color_modes', 'color_temp_kelvin', 'min_color_temp_kelvin', 'max_color_temp_kelvin', 'hs_color', 'rgb_color', 'effect', 'effect_list', 'supported_features'],
  switch: [],
  input_boolean: [],
  scene: [],
  script: ['last_triggered', 'mode', 'current'],
  automation: ['last_triggered', 'mode', 'current'],
  media_player: ['volume_level', 'is_volume_muted', 'media_title', 'media_artist', 'media_album_name', 'media_content_type', 'media_duration', 'media_position', 'media_position_updated_at', 'source', 'source_list', 'app_name', 'shuffle', 'repeat', 'supported_features'],
  input_number: ['min', 'max', 'step', 'mode'],
  input_select: ['options'],
  input_text: ['min', 'max', 'pattern', 'mode'],
  input_datetime: ['has_date', 'has_time', 'timestamp'],
  button: [],
  timer: ['duration', 'remaining', 'finishes_at'],
  assist_satellite: [],
  sensor: ['state_class'],
  binary_sensor: [],
  climate: ['current_temperature', 'temperature', 'target_temp_high', 'target_temp_low', 'hvac_modes', 'hvac_action'],
  weather: ['temperature', 'temperature_unit', 'humidity', 'wind_speed', 'wind_speed_unit', 'pressure', 'pressure_unit'],
  cover: ['current_position'],
  fan: ['percentage', 'preset_mode'],
  sun: ['next_rising', 'next_setting', 'elevation'],
})

const domainOf = (entityId) => String(entityId).split('.')[0]
// The forecast read (forecast()): one canonical weather entity, and only these fields.
const WEATHER_ENTITY = /^weather\.[a-z0-9_]{1,200}$/
const SATELLITE_ENTITY = /^assist_satellite\.[a-z0-9_]{1,200}$/
const FORECAST_TYPES = new Set(['daily', 'hourly'])
const FORECAST_FIELDS = ['datetime', 'condition', 'temperature', 'templow', 'precipitation_probability', 'precipitation', 'humidity', 'wind_speed', 'is_daytime']

function pickAttrs(domain, attrs = {}) {
  const out = {}
  for (const key of [...COMMON_ATTRS, ...(DOMAIN_ATTRS[domain] || [])]) {
    if (attrs[key] !== undefined && attrs[key] !== null) out[key] = attrs[key]
  }
  return out
}

// HA's MediaPlayerEntityFeature bits the Home tab's brown-noise button reads.
const REPEAT_SET = 262144
const MEDIA_ENQUEUE = 2097152

/** Where a media player's sound comes from, as the Home tab shows it. */
export function mediaSource(state, attrs: Record<string, any> = {}) {
  if (!['playing', 'paused', 'buffering'].includes(state)) return undefined
  const text = [attrs.app_name, attrs.source, attrs.media_content_id].filter((v) => typeof v === 'string').join(' ').toLowerCase()
  if (text.includes('spotify')) return 'spotify'
  if (/(^|\s)(file:|local|library:\/\/|media-source:\/\/media_source\/local)/.test(text)) return 'local'
  return 'other'
}

const health = (ok, detail) => ({ ok: Boolean(ok), detail: String(detail) })
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** A new automation's config id: `totem_`, its creation time in base 36 (8 characters until 2059), then 4 random ones. */
export function newAutomationId(at = new Date()) {
  return `totem_${at.getTime().toString(36)}${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`
}

const CREATED_ID = /^totem_([0-9a-z]{8})[0-9a-z]{1,4}$/
const SINCE = Date.UTC(2024, 0, 1) // before any Totem Home wrote an automation

/**
 * Whether an automation is Totem's own: an alarm's (`totem_alarm_*`, its sunrise ramp included)
 * or one Totem created, known by the id it gave it (newAutomationId: a creation time from 2024
 * to now, then the random tail). A `totem_` prefix alone is not enough: totem-home's YAML
 * packages ship `totem_stt_fallback`, which Totem neither made nor can edit.
 */
export function totemOwned(configId, at = new Date()) {
  if (typeof configId !== 'string') return false
  if (configId.startsWith('totem_alarm_')) return true
  const m = CREATED_ID.exec(configId)
  if (!m) return false
  const made = parseInt(m[1], 36)
  return made >= SINCE && made <= at.getTime() + 86_400_000
}

export interface HomeServiceOptions {
  client?: any
  satelliteEntity?: () => string | undefined
  speakerEntity?: () => string | undefined
  now?: () => Date
  log?: (msg: string) => void
  audit?: (entry: Record<string, any>, ctx: Record<string, any>) => void
  registryDebounceMs?: number
  registryMaxWaitMs?: number
  registrySettleMs?: number
  nextAlarm?: () => any
}

export function createHomeService({
  client,
  satelliteEntity = () => process.env.HOME_SATELLITE_ENTITY,
  speakerEntity = () => process.env.HOME_SPEAKER_ENTITY,
  now = () => new Date(),
  log = () => {},
  // `audit(entry, ctx)`: one committed write; ctx is the adapter's { actor, channel, auth }.
  audit = () => {},
  registryDebounceMs = 500,
  // A steady stream of registry events waits at most this long for its read.
  registryMaxWaitMs = 2_000,
  // How long a registry-checked call waits for a pending read before a 503.
  registrySettleMs = 3_000,
  // The alarm engine's next ring for the snapshot ({ id, label, at } or null), §4.
  nextAlarm = () => null,
}: HomeServiceOptions = {}) {
  const states = new Map()      // entity_id -> HA state object
  let areas = []                // [{ area_id, name }]
  let devices = new Map()       // device id -> { area_id, name }
  let registry = new Map()      // entity_id -> { area_id, device_id, hidden_by }
  let loaded = false
  let starting = null
  let unsubs = []
  let offClient = null
  let registryTimer = null
  // No registry read yet, or a reload pending (HA said one changed): until it is
  // read, an entity missing from it is hidden and registry-checked calls refused.
  let registryPending = true
  let registryGen = 0          // bumped by every registry change
  let readSeq = 0              // every registry read, in the order they were started
  let appliedSeq = 0           // the last one applied
  let registryWaitStarted = 0  // the first change of the current debounce window
  let registryRetryMs = 0
  const settleWaiters = new Set<() => void>()

  function setRegistryPending(pending) {
    registryPending = pending
    releaseWaiters()
  }

  // Waiters are let go only once the cache is loaded and the registry current.
  function releaseWaiters() {
    if (!loaded || registryPending) return
    for (const done of settleWaiters) done()
    settleWaiters.clear()
  }

  /** Resolves true once the registry is read and current, false after `timeoutMs`. */
  function registrySettled(timeoutMs = registrySettleMs) {
    if (loaded && !registryPending) return Promise.resolve(true)
    return new Promise((resolve) => {
      const timer = setTimeout(() => { settleWaiters.delete(done); resolve(false) }, timeoutMs)
      timer.unref?.()
      const done = () => { clearTimeout(timer); resolve(true) }
      settleWaiters.add(done)
    })
  }
  let lastHealth = null
  const listeners = new Set<(event: any) => void>()

  const emit = (event) => {
    for (const fn of listeners) {
      try { fn(event) } catch (e) { log(`home listener failed: ${client.scrub(e?.message || e)}`) }
    }
  }

  /** `fn(event)`: { type: 'snapshot', snapshot } | { type: 'entity', … } | { type: 'health', health }. */
  function onEvent(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  // ---- reading HA ------------------------------------------------------------

  /** Reads the registries; applies them only if no change arrived meanwhile (returns whether it did). */
  async function loadRegistries() {
    const gen = registryGen
    const seq = ++readSeq
    const [areaList, deviceList, entityList] = await Promise.all([
      client.command('config/area_registry/list'),
      client.command('config/device_registry/list'),
      client.command('config/entity_registry/list'),
    ])
    // A read started before the one already applied is dropped. A later one is
    // applied even if a change arrived while it was out (it is still fresher than
    // what we hold: after a reconnect, the registry from before the drop), but
    // pending clears only if no change came since it started; the read scheduled
    // for that change follows. Reads are ordered by when they started, not by
    // generation: a reconnect re-reads at the same generation.
    if (seq <= appliedSeq) return false
    appliedSeq = seq
    areas = (Array.isArray(areaList) ? areaList : []).map((a) => ({ area_id: String(a.area_id), name: String(a.name ?? a.area_id) }))
    devices = new Map((Array.isArray(deviceList) ? deviceList : []).map((d) => [d.id, { area_id: d.area_id ?? null, name: d.name_by_user || d.name || null }]))
    registry = new Map((Array.isArray(entityList) ? entityList : []).map((e) => [e.entity_id, {
      area_id: e.area_id ?? null, device_id: e.device_id ?? null, hidden_by: e.hidden_by ?? null,
      platform: e.platform ?? null, entity_category: e.entity_category ?? null,
    }]))
    if (gen === registryGen) setRegistryPending(false)
    return true
  }

  async function loadStates() {
    const list = await client.command('get_states')
    states.clear()
    for (const s of Array.isArray(list) ? list : []) if (s?.entity_id) states.set(s.entity_id, s)
  }

  // One load at a time: a (re)connect and a start can both ask for one.
  let loadingAll = null
  function loadAll() {
    loadingAll ??= (async () => {
      try {
        await Promise.all([loadStates(), loadRegistries()])
        loaded = true
        releaseWaiters()
        emit({ type: 'snapshot', snapshot: snapshot() })
        emitHealth()
      } finally {
        loadingAll = null
      }
    })()
    return loadingAll
  }

  function onStateChanged(event) {
    const id = event?.data?.entity_id
    if (!id) return
    const before = states.has(id) && shown(states.get(id)) ? entityView(states.get(id)) : null
    const next = event.data.new_state
    // A new entity the registry has not told us about yet: read the registry before
    // showing it, so a phone's entity is not sent while its platform is unknown.
    if (next && !event.data.old_state && !registry.has(id) && loaded) onRegistryUpdated()
    if (next) states.set(id, next)
    else states.delete(id)
    if (!loaded) return // nothing is sent before the first full read
    const after = next && shown(next) ? entityView(next) : null
    if (before && after && same(before, after)) return // only attributes we do not pass on changed
    if (!before && !after) return // hidden or a location: never sent
    if (after) {
      emit({ type: 'entity', ...derived(next), entity: after })
    } else if (before) {
      emit({ type: 'entity', entity: before, removed: true })
    }
    emitHealth()
  }

  function scheduleRegistryRead(delay) {
    if (registryTimer) clearTimeout(registryTimer)
    registryTimer = setTimeout(readRegistries, delay)
    registryTimer.unref?.()
  }

  // A change resets the debounce, but never past registryMaxWaitMs from the
  // first change of the window, so a steady stream cannot starve the read.
  function onRegistryUpdated() {
    registryGen += 1
    setRegistryPending(true)
    const at = Date.now()
    if (!registryWaitStarted) registryWaitStarted = at
    scheduleRegistryRead(Math.max(0, Math.min(registryDebounceMs, registryWaitStarted + registryMaxWaitMs - at)))
  }

  async function readRegistries() {
    registryTimer = null
    registryWaitStarted = 0
    try {
      const applied = await loadRegistries()
      registryRetryMs = 0
      if (applied) {
        emit({ type: 'snapshot', snapshot: snapshot() })
        emitHealth()
      }
    } catch (e) {
      // Pending stays, so registry-checked calls keep waiting: read again, backing off,
      // unless a newer change already scheduled a read or the service stopped.
      log(`home registries reload failed: ${client.scrub(e?.message || e)}`)
      registryRetryMs = Math.min(30_000, registryRetryMs ? registryRetryMs * 2 : 500)
      if (!registryTimer && starting) scheduleRegistryRead(registryRetryMs)
    }
  }

  /** Connect, load everything and follow changes. Safe to call again; a no-op once running. */
  function start() {
    if (!client.configured()) return Promise.reject(new HomeError('Home Assistant is not set up', { status: 404, code: 'not_configured' }))
    if (starting) return starting
    starting = (async () => {
      offClient ??= client.on((ev) => {
        if (ev.type === 'connected' || ev.type === 'reconnected') {
          // Changes made while we were away never arrive as events.
          loadAll().catch((e) => log(`home reload after reconnect failed: ${client.scrub(e?.message || e)}`))
        } else {
          emitHealth()
        }
      })
      if (!unsubs.length) {
        unsubs = await Promise.all([
          client.subscribe('state_changed', onStateChanged),
          ...['area_registry_updated', 'device_registry_updated', 'entity_registry_updated'].map((t) => client.subscribe(t, onRegistryUpdated)),
        ])
      }
      await loadAll()
    })()
    starting.catch(() => { starting = null })
    return starting
  }

  /** Loaded and current; starts if needed. */
  async function ready() {
    if (loaded && client.status().connected) return
    if (loaded && starting) {
      // Reconnecting in the background: answer from the cache rather than wait.
      client.connect().catch(() => {})
      return
    }
    await start()
  }

  /** Stop following HA and forget the cache (settings removed or changed). */
  async function stop() {
    if (registryTimer) { clearTimeout(registryTimer); registryTimer = null }
    registryGen += 1 // a read still out belongs to the old connection
    registryWaitStarted = 0
    registryRetryMs = 0
    const pendingUnsubs = unsubs
    unsubs = []
    await Promise.all(pendingUnsubs.map((u) => u().catch?.(() => {})))
    offClient?.()
    offClient = null
    client.close()
    states.clear()
    areas = []
    devices = new Map()
    registry = new Map()
    setRegistryPending(true)
    loaded = false
    starting = null
    lastHealth = null
  }

  /** Drop the connection and start again (new URL or token). One at a time: two saves never interleave. */
  let restarting = Promise.resolve()
  function restart() {
    const run = async () => {
      await stop()
      client.reset()
      if (client.configured()) await start()
    }
    const next = restarting.then(run, run)
    restarting = next.catch(() => {})
    return next
  }

  // ---- the snapshot ----------------------------------------------------------

  function areaIdOf(entityId) {
    const reg = registry.get(entityId)
    if (!reg) return null
    if (reg.area_id) return reg.area_id
    return (reg.device_id && devices.get(reg.device_id)?.area_id) || null
  }

  function entityView(s) {
    const domain = domainOf(s.entity_id)
    const attrs = s.attributes || {}
    return {
      id: s.entity_id,
      domain,
      name: String(attrs.friendly_name || s.entity_id),
      areaId: areaIdOf(s.entity_id),
      state: String(s.state ?? 'unknown'),
      available: s.state !== 'unavailable',
      attrs: pickAttrs(domain, attrs),
    }
  }

  function mediaView(s) {
    const a = s.attributes || {}
    const out: Record<string, any> = { id: s.entity_id, name: String(a.friendly_name || s.entity_id), state: String(s.state) }
    if (typeof a.media_title === 'string') out.title = a.media_title
    if (typeof a.media_artist === 'string') out.artist = a.media_artist
    if (typeof a.volume_level === 'number') out.volume = a.volume_level
    if (typeof a.is_volume_muted === 'boolean') out.muted = a.is_volume_muted
    const source = mediaSource(s.state, a)
    if (source) out.source = source
    const features = typeof a.supported_features === 'number' ? a.supported_features : 0
    if (features & REPEAT_SET) out.canRepeat = true
    if (features & MEDIA_ENQUEUE) out.canEnqueue = true
    return out
  }

  function automationView(s) {
    const a = s.attributes || {}
    const configId = typeof a.id === 'string' && AUTOMATION_ID.test(a.id) ? a.id : null
    return {
      id: configId || s.entity_id,
      entityId: s.entity_id,
      name: String(a.friendly_name || s.entity_id),
      enabled: s.state === 'on',
      lastTriggered: typeof a.last_triggered === 'string' ? a.last_triggered : null,
      ownedByTotem: totemOwned(configId, now()),
      editable: Boolean(configId),
    }
  }

  /** The derived lists one entity belongs to, for an `entity` event. */
  function derived(s) {
    const domain = domainOf(s.entity_id)
    if (domain === 'media_player') return { media: mediaView(s) }
    if (domain === 'scene') return { scene: { id: s.entity_id, name: String(s.attributes?.friendly_name || s.entity_id), areaId: areaIdOf(s.entity_id) } }
    if (domain === 'automation') return { automation: automationView(s) }
    return {}
  }

  const shown = (s) => {
    const reg = registry.get(s.entity_id)
    if (!reg && registryPending) return false // its platform is not known yet
    return !reg?.hidden_by && !isLocation(s, reg)
  }
  const visible = () => [...states.values()].filter(shown)
  const ofDomain = (domain) => visible().filter((s) => domainOf(s.entity_id) === domain)

  // The voice satellite and the speaker an alarm rings on: named in settings, else
  // the first assist satellite and the media player on its device (a Voice PE has
  // one), else the first media player.
  function satelliteState() {
    const named = String(satelliteEntity() || '').trim()
    if (named) return states.get(named) || null
    return ofDomain('assist_satellite')[0] || null
  }

  function speakerState() {
    const named = String(speakerEntity() || '').trim()
    if (named) return states.get(named) || null
    const players = ofDomain('media_player')
    const sat = satelliteState()
    const satDevice = sat && registry.get(sat.entity_id)?.device_id
    return (satDevice && players.find((p) => registry.get(p.entity_id)?.device_id === satDevice)) || players[0] || null
  }

  function healthView() {
    const st = client.status()
    const ha = st.connected
      ? health(true, st.haVersion ? `Connected to Home Assistant ${st.haVersion}` : 'Connected')
      : health(false, st.error || 'Not connected')
    const sat = satelliteState()
    const satellite = !sat
      ? health(false, String(satelliteEntity() || '').trim() ? `${satelliteEntity()} not found` : 'No voice satellite found')
      : health(st.connected && sat.state !== 'unavailable', `${sat.attributes?.friendly_name || sat.entity_id}: ${sat.state}`)
    const spk = speakerState()
    let speaker
    if (!spk) speaker = health(false, String(speakerEntity() || '').trim() ? `${speakerEntity()} not found` : 'No speaker found')
    else {
      const name = spk.attributes?.friendly_name || spk.entity_id
      const muted = spk.attributes?.is_volume_muted === true
      speaker = health(st.connected && spk.state !== 'unavailable' && !muted, muted ? `${name}: muted` : `${name}: ${spk.state}`)
    }
    return { ha, satellite, speaker }
  }

  function emitHealth() {
    const h = healthView()
    if (lastHealth && same(lastHealth, h)) return
    lastHealth = h
    emit({ type: 'health', health: h })
  }

  function snapshot() {
    const list = visible()
    const byDomain = (d) => list.filter((s) => domainOf(s.entity_id) === d)
    return {
      areas: areas.map((a) => ({ id: a.area_id, name: a.name })),
      entities: list.map(entityView),
      scenes: byDomain('scene').map((s) => ({ id: s.entity_id, name: String(s.attributes?.friendly_name || s.entity_id), areaId: areaIdOf(s.entity_id) })),
      media: byDomain('media_player').map(mediaView),
      health: healthView(),
      automations: byDomain('automation').map(automationView),
      nextAlarm: (() => { try { return nextAlarm() } catch (e) { log(`home nextAlarm failed: ${client.scrub(e?.message || e)}`); return null } })(),
      generatedAt: now().toISOString(),
    }
  }

  // ---- reads for routes and agents -------------------------------------------

  async function getSnapshot() {
    await ready()
    return snapshot()
  }

  async function getState(entityId) {
    await ready()
    const s = states.get(String(entityId || ''))
    return s && shown(s) ? entityView(s) : null
  }

  // A voice confirmation must not use a stale playing state from the socket cache.
  // Read only a visible player. Keep the same attribute filtering as getState.
  async function readPlayer(id: string) {
    if (!/^media_player\.[a-z0-9_]{1,200}$/.test(id) || !await getState(id)) return null
    const state = await client.rest('GET', '/api/states/' + id, { timeoutMs: 750 })
    if (state?.entity_id !== id || !shown(state)) return null
    return { ...entityView(state), loop: playingLoop(state.attributes || {}) }
  }

  /**
   * One weather entity's forecast: the single read-only service call Totem makes
   * outside the allowlist, `weather.get_forecasts` with its response, fixed here.
   * The id must be one canonical `weather.*` entity that the snapshot shows; nothing
   * is written, and `call_service` still refuses `weather` (home/forecast.test.ts).
   * Only the forecast fields below are passed on.
   */
  async function forecast(entityId, type = 'daily') {
    if (!client.status().configured) throw new HomeError('Home Assistant is not set up', { status: 409, code: 'not_configured' })
    const id = typeof entityId === 'string' ? entityId : ''
    if (!WEATHER_ENTITY.test(id)) throw new HomeError('a forecast is read from one weather entity, by its id (weather.name)', { status: 400, code: 'bad_request' })
    if (!FORECAST_TYPES.has(type)) throw new HomeError('a forecast is daily or hourly', { status: 400, code: 'bad_request' })
    await ready()
    const s = states.get(id)
    if (!s || !shown(s)) throw new HomeError(`No weather entity ${id} in Home Assistant`, { status: 404, code: 'not_found' })
    const out = await client.command('call_service', {
      domain: 'weather', service: 'get_forecasts', target: { entity_id: id }, service_data: { type }, return_response: true,
    })
    const list = out?.response?.[id]?.forecast
    return {
      entityId: id,
      type,
      forecast: (Array.isArray(list) ? list : []).slice(0, 48).map((f) => Object.fromEntries(FORECAST_FIELDS.filter((k) => f?.[k] !== undefined && f?.[k] !== null).map((k) => [k, f[k]]))),
    }
  }

  /**
   * Ask the owner something out loud on a voice satellite and listen for his answer:
   * the third fixed call outside the generic path, `assist_satellite.ask_question` with
   * its response (the generic path drops responses). The satellite speaks `question`,
   * listens once, and HA returns what it heard, matched to one of `answers` when they
   * are given ({ id, sentences }). Answers `{ id, sentence }`, the sentence '' when
   * nothing was heard. Audited like a service call (home.ask_question).
   */
  async function askQuestion(entityId, question, { answers = [], timeoutMs = 60_000, ctx = {} }: { answers?: { id: string; sentences: string[] }[]; timeoutMs?: number; ctx?: Record<string, any> } = {}) {
    if (!client.status().configured) throw new HomeError('Home Assistant is not set up', { status: 409, code: 'not_configured' })
    const id = typeof entityId === 'string' ? entityId : ''
    if (!SATELLITE_ENTITY.test(id)) throw new HomeError('a question is asked on one assist satellite, by its id', { status: 400, code: 'bad_request' })
    const text = typeof question === 'string' ? question.replace(/\s+/g, ' ').trim().slice(0, 400) : ''
    if (!text) throw new HomeError('a question needs words', { status: 400, code: 'bad_request' })
    await ready()
    const s = states.get(id)
    if (!s || !shown(s)) throw new HomeError(`No voice satellite ${id} in Home Assistant`, { status: 404, code: 'not_found' })
    const choices = (Array.isArray(answers) ? answers : []).slice(0, 10)
      .map((a) => ({ id: String(a?.id || '').slice(0, 40), sentences: (Array.isArray(a?.sentences) ? a.sentences : []).map((x) => String(x).slice(0, 120)).filter(Boolean).slice(0, 8) }))
      .filter((a) => a.id && a.sentences.length)
    const out = await client.command('call_service', {
      domain: 'assist_satellite', service: 'ask_question', target: { entity_id: id },
      service_data: { question: text, preannounce: false, ...(choices.length ? { answers: choices } : {}) },
      return_response: true,
    }, { timeoutMs })
    record('home.ask_question', id, { answers: choices.length }, ctx)
    const r = out?.response?.[id] || out?.response || {}
    return { id: typeof r.id === 'string' ? r.id : null, sentence: typeof r.sentence === 'string' ? r.sentence.trim().slice(0, 500) : '' }
  }

  /**
   * The entities on a voice satellite's own device other than the satellite (its LED
   * ring, its mute switch, its speaker): the voice lane never takes the ring for a room light.
   */
  async function satelliteParts() {
    await ready()
    const sats = new Set([...registry.entries()].filter(([eid, r]) => eid.startsWith('assist_satellite.') && r?.device_id).map(([, r]) => r.device_id))
    return [...registry.entries()].filter(([eid, r]) => r?.device_id && sats.has(r.device_id) && !eid.startsWith('assist_satellite.')).map(([eid]) => eid)
  }

  /**
   * Music Assistant playlists by name, for the alarm editor: the second fixed read
   * outside the allowlist, `music_assistant.search` with its response, playlists only,
   * name and URI, at most 20, a query of at most 100 characters. Nothing is written,
   * and `call_service` refuses `music_assistant.search` (home/music-search.test.ts).
   * The Music Assistant entry is the first loaded `music_assistant` config entry.
   */
  async function musicSearch(query, { limit = 20 } = {}) {
    if (!client.status().configured) throw new HomeError('Home Assistant is not set up', { status: 409, code: 'not_configured' })
    const name = typeof query === 'string' ? query.trim() : ''
    if (!name || name.length > 100) throw new HomeError('a music search is 1 to 100 characters', { status: 400, code: 'bad_request' })
    const max = Math.max(1, Math.min(20, Math.floor(Number(limit)) || 20))
    await ready()
    const entries = await client.command('config_entries/get', { domain: 'music_assistant' })
    const entry = (Array.isArray(entries) ? entries : []).find((e) => e?.domain === 'music_assistant' && e?.state === 'loaded' && typeof e.entry_id === 'string')
    if (!entry) throw new HomeError('Music Assistant is not set up in Home Assistant', { status: 404, code: 'not_found' })
    const out = await client.command('call_service', {
      domain: 'music_assistant', service: 'search',
      service_data: { config_entry_id: entry.entry_id, name, media_type: ['playlist'], limit: max },
      return_response: true,
    })
    const list = out?.response?.playlists
    const playlists = (Array.isArray(list) ? list : [])
      .filter((p) => typeof p?.uri === 'string' && typeof p?.name === 'string' && p.uri && p.name)
      // An alarm's brown noise is the `brown` sound; a playlist of it would stream from Spotify.
      .filter((p) => !BROWN_NOISE_NAME.test(p.name))
      .slice(0, max)
      .map((p) => ({ name: p.name.slice(0, 200), uri: p.uri.slice(0, 300) }))
    return { query: name, playlists }
  }

  /** Entities, filtered: `domain`, `areaId`, and `query` (words in the name or id). */
  async function listEntities({ domain, areaId, query, limit = 200 }: { domain?: string; areaId?: string; query?: string; limit?: number } = {}) {
    await ready()
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
    const max = Math.max(1, Math.min(1000, Number(limit) || 200))
    const all = visible().map(entityView).filter((e) => (!domain || e.domain === domain)
      && (!areaId || e.areaId === areaId)
      && words.every((w) => e.name.toLowerCase().includes(w) || e.id.includes(w)))
    return { entities: all.slice(0, max), count: all.length, truncated: all.length > max, areas: areas.map((a) => ({ id: a.area_id, name: a.name })) }
  }

  // ---- control ---------------------------------------------------------------

  // What HA's registry and states know about an entity a call or step names: an
  // alarm automation by its config id, a configuration or diagnostic button.
  function entityRule(domain, _service, id) {
    // Fail closed: these rules read the cache, so without it nothing passes.
    if (REGISTRY_CHECKED.has(domain) && (!loaded || registryPending)) {
      throw new HomeError(`Home Assistant's entities are still being read, so ${domain} calls wait; try again in a moment`, { status: 503, code: 'not_ready' })
    }
    if (domain === 'automation' && String(states.get(id)?.attributes?.id || '').startsWith(ALARM_ID_PREFIX)) {
      return `${id} is an alarm automation, which the alarm engine owns`
    }
    if (domain === 'button') {
      const reg = registry.get(id)
      if (!reg) return `${id} is not a button Home Assistant knows`
      if (reg.entity_category) return `${id} is a ${reg.entity_category} button, pressed only from Home Assistant's own settings`
    }
    return null
  }

  // A refusal is audited too, as denied: nothing was written, but someone asked.
  function refused(action, target, error, ctx): never {
    if (error instanceof HomeError && error.status === 400 && ['not_allowed', 'reserved'].includes(error.code)) {
      record(action, target, { refused: error.code }, ctx, { status: 'denied', error: error.message })
    } else if (error instanceof HomeError && error.code === 'not_ready') {
      // Not a policy refusal: the cache was not ready, so nothing was decided.
      record(action, target, { notReady: true }, ctx, { status: 'skipped', error: error.message })
    }
    throw error
  }

  /** A call as Totem would send it, checked against the allowlist and the cache, without sending it. */
  const checkCall = (input) => checkServiceCall(input, { entityRule })

  async function doCall(input, opts = {}) {
    const { domain, service, body, targets } = checkCall(input)
    const changed = await client.callService(domain, service, body, opts)
    for (const s of Array.isArray(changed) ? changed : []) if (s?.entity_id) states.set(s.entity_id, s)
    return { domain, service, body, targets, changed: (Array.isArray(changed) ? changed : []).filter((s) => s?.entity_id && shown(s)).map(entityView) }
  }

  function record(action, target, detail, ctx, outcome = {}) {
    try { audit({ action, target, summary: `${action} ${target}`.trim(), detail, ...outcome }, ctx || {}) } catch (e) { log(`home audit failed: ${client.scrub(e?.message || e)}`) }
  }

  /**
   * One service call through the allowlist. Returns the entities HA says changed.
   * `timeoutMs`: for a call HA holds open on purpose (a satellite speaking).
   */
  async function callService(input: Record<string, any> = {}, ctx = {}, { timeoutMs }: { timeoutMs?: number } = {}) {
    // Entity rules need the cache for these domains; the domain as the allowlist will read it.
    const domain = typeof input?.domain === 'string' ? input.domain.trim().toLowerCase() : ''
    if (REGISTRY_CHECKED.has(domain)) {
      await ready()
      await registrySettled() // a create-then-enable waits out the registry read it caused
    }
    const called = await doCall(input, timeoutMs ? { timeoutMs } : {})
      .catch((e) => refused('home.call_service', `${String(input?.domain ?? '').slice(0, 40)}.${String(input?.service ?? '').slice(0, 40)}`, e, ctx))
    const { targets: t, changed } = called
    const targets = [...t.entityIds, ...t.areaIds, ...t.deviceIds, ...t.floorIds, ...t.labelIds]
    record('home.call_service', `${called.domain}.${called.service}`, { targets: targets.slice(0, 20), changed: changed.length }, ctx)
    return { ok: true, domain: called.domain, service: called.service, changed }
  }

  // ---- automations -----------------------------------------------------------

  async function listAutomations() {
    await ready()
    return ofDomain('automation').map(automationView)
  }

  function automationId(id) {
    const v = String(id ?? '').trim()
    if (!AUTOMATION_ID.test(v)) throw new HomeError('automation id must be letters, digits, _ or -', { status: 400, code: 'bad_request' })
    return v
  }

  /** An id the generic write and delete paths may touch: not one of the alarm engine's. */
  function writableId(id) {
    const v = automationId(id)
    if (v.startsWith(ALARM_ID_PREFIX)) throw new HomeError('alarm automations are edited through the alarm tools, not here', { status: 400, code: 'reserved' })
    return v
  }

  async function getAutomation(id) {
    const config = await client.automationConfig.get(automationId(id))
    return { id: automationId(id), config }
  }

  /** Creates or replaces an automation. An agent's new automation gets a `totem_` id. */
  async function upsertAutomation({ id, config }: { id?: string; config?: any } = {}, ctx = {}) {
    const created = !id
    let target
    let checked
    try {
      target = created ? newAutomationId(now()) : writableId(id)
      await ready()
      await registrySettled()
      checked = checkAutomationConfig(config, { entityRule })
    } catch (e) {
      refused('home.automation.upsert', String(id ?? 'new').slice(0, 80), e, ctx)
    }
    await client.automationConfig.put(target, { ...checked, id: target })
    record('home.automation.upsert', target, { alias: checked.alias, created }, ctx)
    return { ok: true, id: target, created }
  }

  async function deleteAutomation(id, ctx = {}) {
    let target
    try { target = writableId(id) } catch (e) { refused('home.automation.delete', String(id ?? '').slice(0, 80), e, ctx) }
    await client.automationConfig.delete(target)
    record('home.automation.delete', target, null, ctx)
    return { ok: true, id: target }
  }

  /** The automation's entity, by config id or entity id. */
  async function automationEntity(id) {
    await ready()
    const v = String(id ?? '').trim()
    const found = ofDomain('automation').find((s) => s.entity_id === v || s.attributes?.id === v)
    if (!found) throw new HomeError(`No automation ${v.slice(0, 80)} in Home Assistant`, { status: 404, code: 'not_found' })
    return found.entity_id
  }

  async function runAutomation(id, action, ctx = {}) {
    const service = { trigger: 'trigger', enable: 'turn_on', disable: 'turn_off' }[action]
    if (!service) throw new HomeError('unknown automation action', { status: 400, code: 'bad_request' })
    // The registry read a just-created automation caused is waited out before the
    // lookup, so create-then-enable finds it.
    await ready()
    await registrySettled()
    const entityId = await automationEntity(id)
    await doCall({ domain: 'automation', service, target: { entity_id: entityId } })
      .catch((e) => refused(`home.automation.${action}`, String(id).slice(0, 80), e, ctx))
    record(`home.automation.${action}`, String(id), { entityId }, ctx)
    const s = states.get(entityId)
    return { ok: true, id: String(id), entityId, enabled: s ? s.state === 'on' : null }
  }

  /** The satellite and speaker an alarm rings on (entity ids or null), for the alarm engine. */
  async function alarmTargets(satelliteId = null) {
    await ready()
    if (satelliteId) {
      const sat = states.get(satelliteId)
      if (!satelliteId.startsWith('assist_satellite.') || !sat || !shown(sat)) return null
      const device = registry.get(satelliteId)?.device_id
      const speaker = device && ofDomain('media_player').find((s) => registry.get(s.entity_id)?.device_id === device)
      const available = (entity) => entity && !['unavailable', 'unknown'].includes(entity.state)
      if (!available(speaker) && !available(sat)) return null
      return { satellite: satelliteId, speaker: speaker?.entity_id || '' }
    }
    return { satellite: satelliteState()?.entity_id || null, speaker: speakerState()?.entity_id || null }
  }

  const status = () => {
    const st = client.status()
    return { configured: st.configured, connected: st.connected, haVersion: st.haVersion, error: st.error }
  }

  return {
    start, stop, restart, ready, onEvent, status, alarmTargets,
    // Another Home module's event on the same stream (the alarm engine's `alarm` events).
    publish: (event) => emit(event),
    snapshot: getSnapshot, getState, readPlayer, forecast, musicSearch, askQuestion, satelliteParts, listEntities, callService, checkCall,
    listAutomations, getAutomation, upsertAutomation, deleteAutomation, runAutomation,
  }
}
