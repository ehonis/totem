// home/admin.ts — Home Assistant's admin, for the owner's dashboard only
// (docs/home-design.md §6, docs/home.md § Admin).
//
// Zigbee pairing, adding an integration through HA's config-flow API, areas,
// device and entity names, the voice pipelines' settings, and update and backup
// status. Each is one narrow function over one HA command; nothing here takes a
// command name, a path or a service from its caller. It is never reached through
// the generic service path (`/api/home/call` refuses the `zha`, `backup` and
// config domains), and no gateway or `/mcp` tool calls it (invariant 6: agents
// get no admin). Its write routes are approval routes (auth/approval-routes.ts).
//
// Starting and stepping a config flow is REST in HA (`/api/config/config_entries/
// flow`); everything else is the WebSocket. Every write is audited once it is
// done, without the values a flow step carries (they can be passwords).
import { HomeError } from './client.ts'
import { isLocation, LOCATION_PLATFORMS } from './service.ts'

const DESCRIPTIONS_TTL_MS = 60 * 60_000
const TRANSLATIONS_TTL_MS = 60 * 60_000
const PERMIT_DEFAULT_S = 60
const PERMIT_MAX_S = 254 // ZHA's own limit
const LATE_JOIN_MS = 60_000 // a device still being interviewed as the window shuts
const JOINED_KEEP_MS = 5 * 60_000 // a joined device stays in "just joined" this long after its window closes
// Where HA's own flows come from when nobody started them: what it found on the network, a
// port or another integration (config_entries' DISCOVERY_SOURCES, less import and system,
// plus ESPHome's own). A reauth flow is not a discovery: it marks its integration instead.
const DISCOVERY_SOURCES = new Set(['bluetooth', 'dhcp', 'discovery', 'esphome', 'hardware', 'hassio', 'homekit', 'integration_discovery', 'mqtt', 'ssdp', 'usb', 'zeroconf'])
// The fields of a pipeline the owner may change here. The name is not one: the
// STT fallback (totem-home's voice runbook) finds the pipelines by name.
const PIPELINE_FIELDS = Object.freeze({
  conversationEngine: 'conversation_engine',
  conversationLanguage: 'conversation_language',
  sttEngine: 'stt_engine',
  sttLanguage: 'stt_language',
  ttsEngine: 'tts_engine',
  ttsLanguage: 'tts_language',
  ttsVoice: 'tts_voice',
  preferLocalIntents: 'prefer_local_intents',
})
// The two pipelines totem-home's voice runbook sets up, by name: the STT fallback moves
// the satellites from the main one to the local one when whisper is down.
const PROTECTED_PIPELINES = Object.freeze({ Totem: 'main', 'Local only': 'local' })
const roleOf = (name) => PROTECTED_PIPELINES[String(name ?? '')] || null
const HA_LOCAL_AGENT = 'conversation.home_assistant'
// What a pipeline update must carry back unchanged (HA's update replaces the whole record).
const PIPELINE_KEPT = ['name', 'language', 'wake_word_entity', 'wake_word_id']

const bad = (message, code = 'bad_request') => new HomeError(message, { status: 400, code })
const missing = (message) => new HomeError(message, { status: 404, code: 'not_found' })

const HANDLER = /^[a-z0-9_]{1,64}$/
const FLOW_ID = /^[A-Za-z0-9]{1,64}$/
const REGISTRY_ID = /^[A-Za-z0-9_-]{1,128}$/
const ENTITY_ID = /^[a-z0-9_]{1,64}\.[a-z0-9_]{1,255}$/
const PIPELINE_ID = /^[A-Za-z0-9_-]{1,64}$/
const ENGINE_ID = /^[a-z0-9_]{1,64}(\.[a-z0-9_]{1,255})?$/
const LANGUAGE = /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$/

const clean = (value, max = 100) => {
  const v = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : ''
  return v.slice(0, max)
}
const checked = (value, pattern, what) => {
  const v = String(value ?? '')
  if (!pattern.test(v)) throw bad(`bad ${what}`)
  return v
}
const objectOr = (value, what) => {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw bad(`${what} must be an object`)
  return value
}
const iso = (value) => {
  if (value === null || value === undefined || value === '') return null
  const t = typeof value === 'number' ? value * 1000 : Date.parse(String(value))
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

/**
 * `client`: home/client.ts. `audit(entry, ctx)`: the action log. `now()`: a Date
 * (tests move it).
 */
export function createHomeAdmin({ client, audit = () => {}, log = () => {}, now = () => new Date() }: { client?: any; audit?: (entry: Record<string, any>, ctx: Record<string, any>) => unknown; log?: (msg: string) => void; now?: () => Date } = {}) {
  let descriptions = null // { at, names: Map<domain, name> }
  const translations = new Map() // domain -> { at, resources }
  let permit = null // { until, joined: [{ id, keepUntil }] }
  let deviceWatch = null // the kept device_registry_updated subscription

  function record(action, target, detail, ctx) {
    try { audit({ action, target, summary: `${action} ${target}`.trim(), detail }, ctx || {}) } catch (e) { log(`home admin audit failed: ${client.scrub(e?.message || e)}`) }
  }

  // ---- what is there ------------------------------------------------------------

  const registries = async () => {
    const [areas, devices, entities, states, entries] = await Promise.all([
      client.command('config/area_registry/list'),
      client.command('config/device_registry/list'),
      client.command('config/entity_registry/list'),
      client.command('get_states'),
      client.command('config_entries/get'),
    ])
    return {
      areas: Array.isArray(areas) ? areas : [],
      devices: Array.isArray(devices) ? devices : [],
      entities: Array.isArray(entities) ? entities : [],
      states: new Map((Array.isArray(states) ? states : []).map((s) => [s.entity_id, s])),
      entries: Array.isArray(entries) ? entries : [],
    }
  }

  /** The device's integration (its primary config entry's domain), or null. */
  const domainOf = (device, entries) => {
    const id = device.primary_config_entry || device.config_entry_id || device.config_entries?.[0]
    return entries.find((e) => e.entry_id === id)?.domain || null
  }

  /** Entities and devices as the admin screens show them: no location, no services, no config or diagnostic entities. */
  function view(reg) {
    const entities = []
    const hiddenDevices = new Set()
    for (const d of reg.devices) {
      if (d.entry_type === 'service' || LOCATION_PLATFORMS.has(domainOf(d, reg.entries))) hiddenDevices.add(d.id)
    }
    for (const e of reg.entities) {
      const s = reg.states.get(e.entity_id) || { entity_id: e.entity_id, state: '', attributes: {} }
      if (isLocation(s, e)) continue
      if (e.device_id && hiddenDevices.has(e.device_id)) continue
      if (e.entity_category) continue
      entities.push({
        id: e.entity_id,
        domain: e.entity_id.split('.')[0],
        name: clean(e.name || s.attributes?.friendly_name || e.original_name || e.entity_id, 200),
        ownName: e.name ? clean(e.name, 200) : null,
        areaId: e.area_id || null,
        deviceId: e.device_id || null,
        disabled: Boolean(e.disabled_by),
      })
    }
    const devices = reg.devices.filter((d) => !hiddenDevices.has(d.id)).map((d) => ({
      id: d.id,
      name: clean(d.name_by_user || d.name || 'Unnamed device', 200),
      ownName: d.name_by_user ? clean(d.name_by_user, 200) : null,
      areaId: d.area_id || null,
      manufacturer: d.manufacturer ? clean(d.manufacturer) : null,
      model: d.model ? clean(d.model) : null,
      integration: domainOf(d, reg.entries),
      entityIds: entities.filter((e) => e.deviceId === d.id).map((e) => e.id),
    }))
    // Each area's members as HA counts them (hidden ones too), so the screens never
    // offer a delete the bridge will refuse.
    const areas = reg.areas.map((a) => {
      const count = reg.devices.filter((d) => d.area_id === a.area_id).length + reg.entities.filter((e) => e.area_id === a.area_id).length
      const shown = devices.filter((d) => d.areaId === a.area_id).length + entities.filter((e) => e.areaId === a.area_id).length
      return { id: a.area_id, name: clean(a.name, 200), count, hidden: Math.max(0, count - shown) }
    })
    return { areas, devices, entities }
  }

  async function registry() {
    return view(await registries())
  }

  // ---- Zigbee pairing -----------------------------------------------------------

  /** ZHA's state in HA: 'loaded', 'not_loaded' (an entry that failed or is off: its state), or 'missing'. */
  async function zhaState() {
    const entries = (await client.command('config_entries/get')) || []
    const zha = (Array.isArray(entries) ? entries : []).filter((e) => e.domain === 'zha')
    if (!zha.length) return { state: 'missing', detail: null }
    if (zha.some((e) => e.state === 'loaded')) return { state: 'loaded', detail: null }
    const e = zha[0]
    return { state: 'not_loaded', detail: e.disabled_by ? 'disabled' : String(e.state || 'not loaded').replace(/_/g, ' ') }
  }

  /** The window, and what joined: each device is kept until five minutes after its own window closed. */
  function permitView() {
    const t = now().getTime()
    if (!permit) return { until: null, secondsLeft: 0, joined: [] }
    permit.joined = permit.joined.filter((j) => j.keepUntil > t)
    const open = permit.until > t
    if (!open && !permit.joined.length) permit = null
    return {
      until: open ? new Date(permit.until).toISOString() : null,
      secondsLeft: open ? Math.ceil((permit.until - t) / 1000) : 0,
      joined: permit ? permit.joined.map((j) => j.id) : [],
    }
  }

  async function zigbee() {
    const zha = await zhaState()
    const p = permitView()
    let joined = []
    if (p.joined.length) {
      const v = view(await registries())
      // Only what ZHA added: another integration's new device is not a paired one.
      joined = p.joined.map((id) => v.devices.find((d) => d.id === id)).filter((d) => d && d.integration === 'zha')
    }
    return { available: zha.state === 'loaded', zha: zha.state, zhaDetail: zha.detail, until: p.until, secondsLeft: p.secondsLeft, joined }
  }

  async function watchDevices() {
    if (deviceWatch) return
    deviceWatch = client.subscribe('device_registry_updated', (event) => {
      const data = event?.data || {}
      if (data.action !== 'create' || typeof data.device_id !== 'string' || !permit) return
      // Joined while the window was open, or within a minute after (a slow interview).
      if (now().getTime() > permit.until + LATE_JOIN_MS) return
      if (!permit.joined.some((j) => j.id === data.device_id)) permit.joined.push({ id: data.device_id, keepUntil: permit.until + JOINED_KEEP_MS })
    })
    try { await deviceWatch } catch (e) { deviceWatch = null; throw e }
  }

  async function permitJoin({ duration }: { duration?: any } = {}, ctx = {}) {
    if (duration !== undefined && duration !== null && typeof duration !== 'number') throw bad('duration must be a number of seconds')
    const seconds = duration === undefined || duration === null ? PERMIT_DEFAULT_S : duration
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > PERMIT_MAX_S) throw bad(`duration must be 0 to ${PERMIT_MAX_S} seconds`)
    const zha = await zhaState()
    if (zha.state !== 'loaded') {
      throw new HomeError(zha.state === 'missing' ? 'Zigbee (ZHA) is not set up in Home Assistant' : `Zigbee (ZHA) is in Home Assistant but not running (${zha.detail})`, { status: 409, code: 'no_zha' })
    }
    await watchDevices()
    // HA's own service (zha.permit; the WebSocket's is zha/devices/permit, for one device).
    await client.callService('zha', 'permit', { duration: seconds })
    const t = now().getTime()
    // What joined earlier stays until its own five minutes are up, a new window or not
    // (pairing several in a row); Stop ends the window now.
    const kept = permitView().joined.length ? permit.joined : []
    permit = { until: t + seconds * 1000, joined: seconds ? kept : kept.map((j) => ({ ...j, keepUntil: Math.min(j.keepUntil, t + JOINED_KEEP_MS) })) }
    record(seconds ? 'home.admin.zigbee.permit' : 'home.admin.zigbee.stop', 'zha', { seconds }, ctx)
    return { ok: true, ...permitView() }
  }

  // ---- integrations and config flows --------------------------------------------

  async function readDescriptions() {
    if (descriptions && now().getTime() - descriptions.at < DESCRIPTIONS_TTL_MS) return descriptions
    const result = await client.command('integration/descriptions', {}, { timeoutMs: 30_000 })
    const names = new Map()
    // Custom (HACS) integrations: HA's flow_handlers list leaves them out, so the ones with a
    // config flow come from here (never helpers, which stay in HA's own UI).
    const custom = new Set()
    for (const [domain, entry] of Object.entries<any>(result?.custom?.integration || {})) {
      if (HANDLER.test(domain) && entry?.config_flow === true && entry?.integration_type !== 'helper') custom.add(domain)
    }
    const take = (domain, entry) => {
      if (entry && typeof entry.name === 'string' && !names.has(domain)) names.set(domain, entry.name)
    }
    for (const group of [result?.core?.integration, result?.custom?.integration]) {
      for (const [domain, entry] of Object.entries<any>(group || {})) {
        // A brand ("Philips") lists its integrations inside it.
        if (entry?.integrations) for (const [sub, inner] of Object.entries(entry.integrations)) take(sub, inner)
        take(domain, entry)
      }
    }
    descriptions = { at: now().getTime(), names, custom }
    return descriptions
  }

  const integrationNames = async () => (await readDescriptions()).names

  async function handlers() {
    const [list, { custom }] = await Promise.all([
      client.rest('GET', '/api/config/config_entries/flow_handlers?type=integration'),
      readDescriptions(),
    ])
    const core = (Array.isArray(list) ? list : []).filter((d) => typeof d === 'string' && HANDLER.test(d))
    return [...new Set([...core, ...custom])]
  }

  async function integrations() {
    const [domains, names, entries] = await Promise.all([handlers(), integrationNames(), client.command('config_entries/get')])
    const available = domains.map((domain) => ({ domain, name: clean(names.get(domain) || domain, 120) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    const nameOf = (domain) => names.get(domain) || domain
    const configured = (Array.isArray(entries) ? entries : [])
      .filter((e) => e.source !== 'system' && e.source !== 'ignore' && !LOCATION_PLATFORMS.has(e.domain))
      .map((e): Record<string, any> => ({ id: e.entry_id, domain: e.domain, name: clean(nameOf(e.domain), 120), title: clean(e.title, 200), state: e.state || null, disabled: Boolean(e.disabled_by) }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.title.localeCompare(b.title))
    // Flows HA started on its own (a dongle or bridge it found) wait for the owner.
    const progress = await client.command('config_entries/flow/progress').catch(() => [])
    const flows = (Array.isArray(progress) ? progress : [])
      .filter((f) => typeof f?.flow_id === 'string' && FLOW_ID.test(f.flow_id) && typeof f.handler === 'string' && HANDLER.test(f.handler) && !LOCATION_PLATFORMS.has(f.handler))
    // A reauth flow marks its integration ("needs signing in again"); it is not something found.
    const reauth = new Set(flows.filter((f) => f.context?.source === 'reauth' && typeof f.context?.entry_id === 'string').map((f) => f.context.entry_id))
    for (const c of configured) c.needsReauth = reauth.has(c.id)
    const discovered = flows.filter((f) => DISCOVERY_SOURCES.has(f.context?.source))
      .map((f) => {
        const ph = f.context?.title_placeholders && typeof f.context.title_placeholders === 'object' ? f.context.title_placeholders : {}
        return { flowId: f.flow_id, domain: f.handler, name: clean(nameOf(f.handler), 120), title: clean(ph.name || '', 120) || null, source: clean(f.context?.source || '', 40) || null }
      })
    return { available, configured, discovered }
  }

  /** The serial ports HA sees, for a `serial_port` field: a pick list, a typed path the fallback. */
  async function serialPorts() {
    const ports = await client.command('usb/list_serial_ports').catch(() => [])
    const list = (Array.isArray(ports) ? ports : []).filter((p) => typeof p?.device === 'string' && p.present !== false).map((p) => {
      const words = [p.manufacturer, p.description].filter((x) => typeof x === 'string' && x && x !== 'n/a').map((x) => clean(x, 80))
      return { value: clean(p.device, 300), label: words.length ? [...new Set(words)].join(' ') : clean(p.device, 200) }
    })
    // The adapter's name alone; its path too only where two read the same.
    return list.map((p) => (list.filter((q) => q.label === p.label).length > 1 ? { ...p, label: `${p.label} (${p.value})` } : p))
  }

  const fieldsWith = (schema, selector, prefix = '') => (Array.isArray(schema) ? schema : []).flatMap((f) =>
    f?.type === 'expandable' ? fieldsWith(f.schema, selector, `${prefix}${f.name}.`) : f?.selector && selector in f.selector ? [`${prefix}${f.name}`] : [])

  /** HA's English strings for a flow: its config and selector strings, and HA's shared ones. */
  async function stringsFor(domains) {
    const out = {}
    const wanted = [...new Set(domains.filter((d) => typeof d === 'string' && HANDLER.test(d)))]
    const stale = wanted.filter((d) => !(translations.get(d) && now().getTime() - translations.get(d).at < TRANSLATIONS_TTL_MS))
    if (stale.length) {
      const [config, selector] = await Promise.all(['config', 'selector'].map((category) =>
        client.command('frontend/get_translations', { language: 'en', category, integration: stale }).catch(() => ({ resources: {} }))))
      for (const d of stale) {
        const resources = {}
        for (const source of [config?.resources, selector?.resources]) {
          for (const [k, v] of Object.entries(source || {})) {
            if (typeof v === 'string' && (k.startsWith(`component.${d}.config.`) || k.startsWith(`component.${d}.selector.`))) resources[k] = v
          }
        }
        translations.set(d, { at: now().getTime(), resources })
      }
    }
    for (const d of wanted) Object.assign(out, translations.get(d)?.resources)
    return out
  }

  /** One step as the clients read it (web/src/home/admin/flowModel.ts): HA's own shape, trimmed. */
  async function stepView(step) {
    if (!step || typeof step !== 'object') throw new HomeError('Home Assistant sent no flow step', { status: 502 })
    const handler = typeof step.handler === 'string' ? step.handler : ''
    const out: Record<string, any> = {
      type: String(step.type || ''),
      flowId: typeof step.flow_id === 'string' ? step.flow_id : null,
      handler,
      stepId: typeof step.step_id === 'string' ? step.step_id : null,
      dataSchema: Array.isArray(step.data_schema) ? step.data_schema : [],
      errors: step.errors && typeof step.errors === 'object' ? step.errors : {},
      placeholders: step.description_placeholders && typeof step.description_placeholders === 'object' ? step.description_placeholders : {},
      menuOptions: Array.isArray(step.menu_options) || (step.menu_options && typeof step.menu_options === 'object') ? step.menu_options : null,
      url: typeof step.url === 'string' && /^https?:\/\//i.test(step.url) ? step.url : null,
      progressAction: typeof step.progress_action === 'string' ? step.progress_action : null,
      reason: typeof step.reason === 'string' ? step.reason : null,
      title: typeof step.title === 'string' ? clean(step.title, 200) : null,
      lastStep: step.last_step === true,
      translationDomain: typeof step.translation_domain === 'string' ? step.translation_domain : null,
    }
    if (step.type === 'create_entry' && step.result && typeof step.result === 'object') out.entry = { id: step.result.entry_id || null, title: clean(step.result.title || step.title, 200) }
    const portFields = fieldsWith(out.dataSchema, 'serial_port')
    if (portFields.length) {
      const ports = await serialPorts()
      out.choices = Object.fromEntries(portFields.map((name) => [name, ports]))
    }
    const strings = await stringsFor([handler, out.translationDomain, 'homeassistant'])
    const names = await integrationNames().catch(() => new Map())
    return { step: out, strings, integration: clean(names.get(handler) || handler, 120) }
  }

  const flowPath = (flowId) => `/api/config/config_entries/flow/${encodeURIComponent(checked(flowId, FLOW_ID, 'flow id'))}`

  async function startFlow({ handler }: { handler?: unknown } = {}, ctx = {}) {
    const domain = checked(handler, HANDLER, 'integration')
    if (!(await handlers()).includes(domain)) throw missing(`No integration ${domain} to add in Home Assistant`)
    const step = await client.rest('POST', '/api/config/config_entries/flow', { json: { handler: domain, show_advanced_options: false }, timeoutMs: 60_000 })
    record('home.admin.flow.start', domain, { step: step?.type || null }, ctx)
    return stepView(step)
  }

  async function getFlow(flowId) {
    return stepView(await client.rest('GET', flowPath(flowId)))
  }

  async function stepFlow(flowId, { input }: { input?: any } = {}, ctx = {}) {
    const path = flowPath(flowId)
    const data = objectOr(input, 'input')
    if (JSON.stringify(data).length > 32 * 1024) throw bad('input is too large')
    let step
    try {
      step = await client.rest('POST', path, { json: data, timeoutMs: 60_000 })
    } catch (e) {
      // HA refused the input: `{ errors: { <field>: "…" } }` or `{ errors: { base: ["… at 'path'"] } }`.
      const errors = e?.status === 400 && e.body?.errors && typeof e.body.errors === 'object' ? e.body.errors : null
      if (!errors) throw e
      const kept = {}
      for (const [k, v] of Object.entries(errors).slice(0, 30)) {
        const words = (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string').map((x) => client.scrub(x)).slice(0, 5)
        if (words.length && /^[A-Za-z0-9_.]{1,120}$/.test(k)) kept[k] = words
      }
      const first = Object.values(kept)[0]?.[0] || 'invalid input'
      throw Object.assign(new HomeError(`Home Assistant didn't accept that: ${first}`, { status: 400, code: 'invalid_input' }), { details: { errors: kept } })
    }
    // The field names only: a step's values can be passwords and keys.
    record('home.admin.flow.step', String(flowId), { handler: step?.handler || null, fields: Object.keys(data).slice(0, 30), next: step?.type || null }, ctx)
    return stepView(step)
  }

  async function abortFlow(flowId, ctx = {}) {
    await client.rest('DELETE', flowPath(flowId))
    record('home.admin.flow.abort', String(flowId), null, ctx)
    return { ok: true }
  }

  // ---- areas, devices, entities ---------------------------------------------------

  const areaName = (name) => {
    const v = clean(name, 100)
    if (!v) throw bad('an area needs a name')
    return v
  }

  // A registry write HA refuses as invalid ("that name is taken", "an entity without a name of
  // its own cannot have an area of its own") is the request's fault, not the connection's: a 400
  // invalid_input with HA's own words, never a 502.
  const registryCommand = (type, payload) => client.command(type, payload).catch((e) => {
    if (e?.code === 'invalid_info' || e?.code === 'invalid_format') throw new HomeError(e.message, { status: 400, code: 'invalid_input' })
    throw e
  })

  async function createArea({ name }: { name?: unknown } = {}, ctx = {}) {
    const area = await registryCommand('config/area_registry/create', { name: areaName(name) })
    record('home.admin.area.create', area?.area_id || '', { name: area?.name ?? null }, ctx)
    return { ok: true, area: { id: area?.area_id, name: clean(area?.name, 200) } }
  }

  async function renameArea(id, { name }: { name?: unknown } = {}, ctx = {}) {
    const areaId = checked(id, REGISTRY_ID, 'area id')
    const area = await registryCommand('config/area_registry/update', { area_id: areaId, name: areaName(name) })
    record('home.admin.area.rename', areaId, { name: area?.name ?? null }, ctx)
    return { ok: true, area: { id: area?.area_id ?? areaId, name: clean(area?.name, 200) } }
  }

  /** Only an empty area: nothing (shown or hidden) is in it. */
  async function deleteArea(id, ctx = {}) {
    const areaId = checked(id, REGISTRY_ID, 'area id')
    const reg = await registries()
    if (!reg.areas.some((a) => a.area_id === areaId)) throw missing('No such area')
    const used = reg.devices.filter((d) => d.area_id === areaId).length + reg.entities.filter((e) => e.area_id === areaId).length
    if (used) throw new HomeError(`The area still has ${used} device${used === 1 ? '' : 's'} or entit${used === 1 ? 'y' : 'ies'} in it; move them first`, { status: 409, code: 'not_empty' })
    await client.command('config/area_registry/delete', { area_id: areaId })
    record('home.admin.area.delete', areaId, null, ctx)
    return { ok: true }
  }

  /** `name`: a string (empty puts HA's own name back), `areaId`: an area id or null; either may be left out. */
  function changesOf({ name, areaId }: { name?: unknown; areaId?: unknown } = {}, areas) {
    const changes: Record<string, any> = {}
    if (name !== undefined) {
      if (name !== null && typeof name !== 'string') throw bad('name must be a string')
      changes.name = clean(name || '', 200) || null
    }
    if (areaId !== undefined) {
      if (areaId !== null && !areas.some((a) => a.area_id === areaId)) throw bad('no such area')
      changes.area_id = areaId
    }
    if (!Object.keys(changes).length) throw bad('nothing to change')
    return changes
  }

  async function updateDevice(id, body = {}, ctx = {}) {
    const deviceId = checked(id, REGISTRY_ID, 'device id')
    const reg = await registries()
    const shown = view(reg).devices.some((d) => d.id === deviceId)
    if (!shown) throw missing('No such device')
    const { name, ...rest } = changesOf(body, reg.areas)
    const payload = { device_id: deviceId, ...rest, ...(name !== undefined ? { name_by_user: name } : {}) }
    await registryCommand('config/device_registry/update', payload)
    // Named or placed: it has been dealt with, so it leaves "just joined".
    if (permit) permit.joined = permit.joined.filter((j) => j.id !== deviceId)
    record('home.admin.device.update', deviceId, { fields: Object.keys(body).filter((k) => k === 'name' || k === 'areaId') }, ctx)
    return { ok: true, ...(await registry()) }
  }

  async function updateEntity(id, body = {}, ctx = {}) {
    const entityId = checked(id, ENTITY_ID, 'entity id')
    const reg = await registries()
    if (!view(reg).entities.some((e) => e.id === entityId)) throw missing('No such entity')
    const payload = { entity_id: entityId, ...changesOf(body, reg.areas) }
    await registryCommand('config/entity_registry/update', payload)
    record('home.admin.entity.update', entityId, { fields: Object.keys(body).filter((k) => k === 'name' || k === 'areaId') }, ctx)
    return { ok: true, ...(await registry()) }
  }

  // ---- voice pipelines -----------------------------------------------------------

  const nameFromState = (states, id) => clean(states.find((s) => s.entity_id === id)?.attributes?.friendly_name || id, 120)

  async function voice() {
    const [pipes, convo, stt, tts, states] = await Promise.all([
      client.command('assist_pipeline/pipeline/list'),
      client.command('conversation/agent/list'),
      client.command('stt/engine/list'),
      client.command('tts/engine/list'),
      client.command('get_states'),
    ])
    const s = Array.isArray(states) ? states : []
    const pipelines = (pipes?.pipelines || []).map((p) => ({
      id: p.id,
      name: clean(p.name, 120),
      language: p.language || null,
      conversationEngine: p.conversation_engine || null,
      conversationLanguage: p.conversation_language || null,
      sttEngine: p.stt_engine || null,
      sttLanguage: p.stt_language || null,
      ttsEngine: p.tts_engine || null,
      ttsLanguage: p.tts_language || null,
      ttsVoice: p.tts_voice || null,
      preferLocalIntents: Boolean(p.prefer_local_intents),
      wakeWord: Boolean(p.wake_word_entity),
      role: roleOf(p.name),
    }))
    return {
      pipelines,
      preferred: pipes?.preferred_pipeline || null,
      conversation: (convo?.agents || []).map((a) => ({ id: a.id, name: clean(a.name || a.id, 120), languages: Array.isArray(a.supported_languages) ? a.supported_languages : '*' === a.supported_languages ? '*' : [] })),
      stt: (stt?.providers || []).map((p) => ({ id: p.engine_id, name: p.name ? clean(p.name, 120) : nameFromState(s, p.engine_id), languages: Array.isArray(p.supported_languages) ? p.supported_languages : [] })),
      tts: (tts?.providers || []).map((p) => ({ id: p.engine_id, name: p.name ? clean(p.name, 120) : nameFromState(s, p.engine_id), languages: Array.isArray(p.supported_languages) ? p.supported_languages : [] })),
    }
  }

  async function voices({ engine, language }: { engine?: unknown; language?: unknown } = {}) {
    const engineId = checked(engine, ENGINE_ID, 'engine')
    const lang = checked(language, LANGUAGE, 'language')
    const result = await client.command('tts/engine/voices', { engine_id: engineId, language: lang })
    return { voices: (result?.voices || []).map((v) => ({ id: String(v.voice_id), name: clean(v.name || v.voice_id, 120) })) }
  }

  async function updatePipeline(id, body = {}, ctx = {}) {
    const pipelineId = checked(id, PIPELINE_ID, 'pipeline id')
    const { confirm = false, ...changes } = objectOr(body, 'body')
    const unknown = Object.keys(changes).filter((k) => !(k in PIPELINE_FIELDS))
    if (unknown.length) throw bad(`${unknown[0] === 'name' ? 'a pipeline keeps its name (the STT fallback finds it by name)' : `cannot change ${String(unknown[0]).slice(0, 40)}`}`)
    if (!Object.keys(changes).length) throw bad('nothing to change')
    const options = await voice()
    const current = (await client.command('assist_pipeline/pipeline/list'))?.pipelines?.find((p) => p.id === pipelineId)
    if (!current) throw missing('No such pipeline')
    const next: Record<string, any> = {}
    for (const key of [...PIPELINE_KEPT, ...Object.values(PIPELINE_FIELDS)]) next[key] = current[key] ?? null
    for (const [key, value] of Object.entries(changes)) {
      const field = PIPELINE_FIELDS[key]
      if (key === 'preferLocalIntents') {
        if (typeof value !== 'boolean') throw bad('preferLocalIntents must be true or false')
        next[field] = value
        continue
      }
      if (value !== null && typeof value !== 'string') throw bad(`${key} must be a string or null`)
      if (key === 'conversationEngine') {
        if (!value || !options.conversation.some((a) => a.id === value)) throw bad('no such conversation agent')
      } else if (key === 'sttEngine') {
        if (value !== null && !options.stt.some((p) => p.id === value)) throw bad('no such speech-to-text engine')
      } else if (key === 'ttsEngine') {
        if (value !== null && !options.tts.some((p) => p.id === value)) throw bad('no such text-to-speech engine')
      } else if (value !== null) {
        checked(value, key === 'ttsVoice' ? /^[A-Za-z0-9_.:+-]{1,128}$/ : LANGUAGE, key)
      }
      next[field] = value
    }
    if (!next.conversation_engine) throw bad('a pipeline needs a conversation agent')
    if (!next.conversation_language) next.conversation_language = next.language
    // A new engine that lists the language under another spelling of the same base ("en" for
    // an engine that lists "en-US") takes that one, unless the change names a language itself.
    const sameBase = (list, lang) => {
      if (!lang || !Array.isArray(list) || !list.length || list.includes(lang)) return lang
      const base = String(lang).split(/[-_]/)[0].toLowerCase()
      return list.find((l) => String(l).toLowerCase() === base) ?? list.find((l) => String(l).split(/[-_]/)[0].toLowerCase() === base) ?? lang
    }
    if ('sttEngine' in changes && !('sttLanguage' in changes)) next.stt_language = sameBase(options.stt.find((p) => p.id === next.stt_engine)?.languages, next.stt_language || next.language)
    if ('ttsEngine' in changes && !('ttsLanguage' in changes)) next.tts_language = sameBase(options.tts.find((p) => p.id === next.tts_engine)?.languages, next.tts_language || next.language)
    // A TTS language the engine does not speak would leave the pipeline mute.
    const ttsEngine = options.tts.find((p) => p.id === next.tts_engine)
    if (('ttsLanguage' in changes || 'ttsEngine' in changes) && next.tts_engine && next.tts_language && Array.isArray(ttsEngine?.languages) && ttsEngine.languages.length
      && !ttsEngine.languages.includes(next.tts_language)) {
      throw bad(`${ttsEngine.name} does not speak ${String(next.tts_language).slice(0, 20)}`, 'unknown_language')
    }
    // A language the engine doesn't list would leave the pipeline deaf or dumb, on any pipeline.
    const speaks = (list, lang) => !lang || !Array.isArray(list) || !list.length || list.includes(lang)
    const sttEngine = options.stt.find((p) => p.id === next.stt_engine)
    if (('sttLanguage' in changes || 'sttEngine' in changes) && sttEngine && !speaks(sttEngine.languages, next.stt_language)) {
      throw bad(`${sttEngine.name} does not understand ${String(next.stt_language).slice(0, 20)}`, 'unknown_language')
    }
    const agent = options.conversation.find((a) => a.id === next.conversation_engine)
    if (('conversationLanguage' in changes || 'conversationEngine' in changes) && agent && agent.languages !== '*' && !speaks(agent.languages, next.conversation_language)) {
      throw bad(`${agent.name} does not answer in ${String(next.conversation_language).slice(0, 20)}`, 'unknown_language')
    }
    // Totem's two pipelines: the fallback depends on both hearing and on the local one
    // answering without Totem (docs/home.md § Admin).
    const role = roleOf(current.name)
    if (role) {
      if ('sttEngine' in changes && next.stt_engine === null) throw bad(`${current.name} needs speech to text: the voice fallback moves the satellites between Totem and Local only`, 'protected')
      if (role === 'local' && 'conversationEngine' in changes && next.conversation_engine !== HA_LOCAL_AGENT) throw bad('Local only answers with Home Assistant\'s own agent, so it works with Totem down', 'protected')
      const engines = ['conversation_engine', 'stt_engine', 'tts_engine'].filter((k) => next[k] !== (current[k] ?? null))
      if (engines.length && confirm !== true) {
        const other = role === 'main' ? 'Local only' : 'Totem'
        throw new HomeError(`${current.name} is one of the voice fallback's two pipelines (with ${other}): change its ${engines.map((k) => k.replace('_engine', '').replace('stt', 'speech to text').replace('tts', 'text to speech')).join(' and ')}?`, { status: 409, code: 'confirm_fallback' })
      }
    }
    const saved = await client.command('assist_pipeline/pipeline/update', { pipeline_id: pipelineId, ...next })
    record('home.admin.pipeline.update', pipelineId, { name: saved?.name ?? current.name, fields: Object.keys(changes) }, ctx)
    return { ok: true, ...(await voice()) }
  }

  // ---- updates and backups ----------------------------------------------------------

  async function system() {
    const [config, states, devices, entities, entries, backups] = await Promise.all([
      client.haConfig(),
      client.command('get_states'),
      client.command('config/device_registry/list'),
      client.command('config/entity_registry/list'),
      client.command('config_entries/get'),
      client.command('backup/info').catch((e) => ({ error: client.scrub(e?.message || e) })),
    ])
    const s = Array.isArray(states) ? states : []
    const reg = Array.isArray(entities) ? entities : []
    const devs = Array.isArray(devices) ? devices : []
    const ents = Array.isArray(entries) ? entries : []
    const updates = s.filter((x) => x.entity_id.startsWith('update.')).map((x) => {
      const a = x.attributes || {}
      return {
        entityId: x.entity_id,
        deviceId: reg.find((r) => r.entity_id === x.entity_id)?.device_id || null,
        title: clean(a.title || a.friendly_name || x.entity_id, 120),
        installed: a.installed_version ? clean(String(a.installed_version), 60) : null,
        latest: a.latest_version ? clean(String(a.latest_version), 60) : null,
        available: x.state === 'on',
      }
    })
    const updateFor = (deviceId) => updates.find((u) => u.deviceId && u.deviceId === deviceId) || null
    const components = []
    const shownDevices = new Set()
    const coreUpdate = updates.find((u) => /^update\.home_assistant_core/.test(u.entityId)) || null
    components.push({ kind: 'ha', name: 'Home Assistant', version: config?.version || client.status().haVersion || null, latest: coreUpdate?.latest ?? null, updateAvailable: Boolean(coreUpdate?.available) })
    const devicesOf = (domain) => devs.filter((d) => ents.some((e) => e.domain === domain && (d.config_entries || []).includes(e.entry_id)))
    for (const d of devicesOf('music_assistant').filter((x) => x.entry_type === 'service' || /music assistant/i.test(x.name || '')).slice(0, 1)) {
      const u = updateFor(d.id)
      shownDevices.add(d.id)
      components.push({ kind: 'music_assistant', name: 'Music Assistant', version: d.sw_version || u?.installed || null, latest: u?.latest ?? null, updateAvailable: Boolean(u?.available) })
    }
    const satellites = new Set(reg.filter((r) => r.entity_id.startsWith('assist_satellite.') && r.device_id).map((r) => r.device_id))
    for (const d of devicesOf('esphome').filter((x) => satellites.has(x.id))) {
      const u = updateFor(d.id)
      shownDevices.add(d.id)
      components.push({ kind: 'satellite', name: clean(d.name_by_user || d.name || 'Voice satellite', 120), version: d.sw_version ? clean(String(d.sw_version), 60) : (u?.installed ?? null), latest: u?.latest ?? null, updateAvailable: Boolean(u?.available) })
    }
    // Every other update HA offers (an integration, a device's firmware), once each.
    const others = updates.filter((u) => u.available && u !== coreUpdate && !shownDevices.has(u.deviceId))
      .map(({ entityId, title, installed, latest }) => ({ entityId, title, installed, latest }))
    let backup: Record<string, any> = { error: null, state: null, last: null, count: 0, lastAutomatic: null, nextAutomatic: null }
    if (backups?.error) backup.error = backups.error
    else {
      const list = (backups?.backups || []).map((b) => ({
        id: b.backup_id,
        name: clean(b.name, 120),
        at: iso(b.date),
        size: typeof b.size === 'number' ? b.size : Object.values<any>(b.agents || {}).reduce((max, a) => Math.max(max, Number(a?.size) || 0), 0) || null,
        agents: Object.keys(b.agents || {}).length,
        failed: (b.failed_agent_ids || []).length > 0,
      })).filter((b) => b.at).sort((a, b) => b.at.localeCompare(a.at))
      backup = {
        error: null,
        state: backups?.state || null,
        last: list[0] || null,
        count: list.length,
        lastAutomatic: iso(backups?.last_completed_automatic_backup),
        nextAutomatic: iso(backups?.next_automatic_backup),
        // HA's last backup job and how it ended ('completed', 'failed', 'in_progress').
        lastEvent: backups?.last_action_event && typeof backups.last_action_event === 'object'
          ? { state: clean(String(backups.last_action_event.state ?? ''), 40) || null, reason: backups.last_action_event.reason ? clean(String(backups.last_action_event.reason), 120) : null }
          : null,
      }
    }
    return { components, updates: others, backup }
  }

  async function backupNow(ctx = {}) {
    // The owner's automatic-backup settings when HA has them (their locations and
    // encryption); otherwise one local backup.
    let config = null
    try { config = await client.command('backup/config/info') } catch {}
    const automatic = (config?.config?.create_backup?.agent_ids || []).length > 0
    const job = automatic
      ? await client.command('backup/generate_with_automatic_settings', {}, { timeoutMs: 30_000 })
      : await client.command('backup/generate', { agent_ids: ['backup.local'], include_homeassistant: true, include_database: true, name: `Totem backup ${now().toISOString().slice(0, 10)}` }, { timeoutMs: 30_000 })
    record('home.admin.backup', automatic ? 'automatic settings' : 'backup.local', { job: job?.backup_job_id ?? null }, ctx)
    return { ok: true, job: job?.backup_job_id ?? null, automatic }
  }

  return {
    registry, zigbee, permitJoin,
    integrations, startFlow, getFlow, stepFlow, abortFlow,
    createArea, renameArea, deleteArea, updateDevice, updateEntity,
    voice, voices, updatePipeline,
    system, backupNow,
  }
}
