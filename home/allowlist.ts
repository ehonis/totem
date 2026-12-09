// home/allowlist.ts — what Totem may ask Home Assistant to do (docs/home-design.md §3).
//
// Totem controls devices; it never administers HA, and it never sets the state of
// something outside the control domains. So a service is allowed by its domain
// and by its own name (SERVICES): `scene.apply` and `scene.create` take any
// entity's state (unlock a lock, open a cover) and are refused, as is every
// service not listed (homeassistant.restart, shell_command.*, hassio.*, …), with a
// 400 before HA sees it. An entity a call targets must be in the call's domain.
//
// An automation written through Totem is held to the same rule, by walking its
// steps the way HA classifies them (script action types): a service call passes
// the service allowlist, a device action only when its domain and type map to an
// allowed service, and a step of any other or unknown type (an `event`, which can
// fire `call_service` or `homeassistant_stop`) is refused. Webhook triggers and
// blueprints are refused too: one opens the automation to the network, the other
// runs actions this walk never sees.
import { HomeError } from './client.ts'
import { noiseSearchRefusal } from './brown-noise.ts'

const TOGGLE = ['turn_on', 'turn_off', 'toggle']
/** domain -> the services Totem may call in it. `script` also takes a script's own name (`script.wake_up`). */
export const SERVICES = Object.freeze({
  light: [...TOGGLE],
  switch: [...TOGGLE],
  scene: ['turn_on', 'reload'],
  script: [...TOGGLE, 'reload'],
  media_player: [...TOGGLE, 'volume_up', 'volume_down', 'volume_set', 'volume_mute', 'media_play', 'media_pause',
    'media_play_pause', 'media_stop', 'media_next_track', 'media_previous_track', 'media_seek', 'play_media',
    'select_source', 'select_sound_mode', 'shuffle_set', 'repeat_set', 'clear_playlist', 'join', 'unjoin'],
  input_boolean: [...TOGGLE, 'reload'],
  input_number: ['set_value', 'increment', 'decrement', 'reload'],
  input_select: ['select_option', 'select_next', 'select_previous', 'select_first', 'select_last', 'set_options', 'reload'],
  input_text: ['set_value', 'reload'],
  input_datetime: ['set_datetime', 'reload'],
  button: ['press'],
  timer: ['start', 'pause', 'cancel', 'finish', 'change', 'reload'],
  automation: ['turn_on', 'turn_off', 'trigger', 'reload'],
  // `search` is not here: its answer is the point, and the generic path drops it (service.musicSearch reads it).
  music_assistant: ['play_media', 'play_announcement', 'transfer_queue', 'get_library', 'get_queue'],
  tts: ['speak'],
  assist_satellite: ['announce', 'start_conversation', 'ask_question'],
})
export const CONTROL_DOMAINS = Object.freeze(Object.keys(SERVICES))
export const AUTOMATION_SERVICES = SERVICES.automation
const NAME = /^[a-z0-9_]{1,64}$/
const TARGET_KEYS = ['entity_id', 'area_id', 'device_id', 'floor_id', 'label_id']
const MAX_DATA_BYTES = 16 * 1024
// The domain an entity a call targets must be in, when it is not the call's own.
const TARGET_DOMAIN = { music_assistant: 'media_player' }

const refuse = (message, code = 'not_allowed') => { throw new HomeError(message, { status: 400, code }) }

/** Whether Totem may call `domain.service`. */
export function serviceAllowed(domain, service) {
  if (!NAME.test(String(domain)) || !NAME.test(String(service))) return false
  const allowed = Object.hasOwn(SERVICES, domain) ? SERVICES[domain] : null
  if (!allowed) return false
  if (allowed.includes(service)) return true
  if (domain === 'script') return true // a script by its own name
  return false
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

// HA renders the keys of a step's or a call's data as templates too
// (cv.template_complex), so `{ "{{ 'entity_id' }}": … }` becomes a target after
// every check here has run. Any key HA would read as a template (its
// is_template_string: `{{`, `{%` or `{#`) is refused, at any depth.
const TEMPLATE_MARK = /\{[{%#]/
function refuseTemplateKeys(value, where, depth = 0) {
  if (depth > 40) refuse(`${where} is nested too deeply`, 'bad_request')
  if (Array.isArray(value)) {
    for (const item of value) refuseTemplateKeys(item, where, depth + 1)
    return
  }
  if (!isPlainObject(value)) return
  for (const [key, inner] of Object.entries(value)) {
    if (TEMPLATE_MARK.test(key)) refuse(`${where} has a key HA would render as a template ("${key.slice(0, 60)}"); name keys plainly`, 'bad_request')
    refuseTemplateKeys(inner, where, depth + 1)
  }
}

// ---- targets: one canonical form, then every rule --------------------------
//
// HA folds the spellings it is given: it lower-cases and trims entity ids, splits
// a comma string, takes `ALL`, resolves an entity registry id (a UUID) in a
// target, and renders templates. A rule that compares what Totem was sent is a
// rule HA's reading can walk past. So the targets of a call or a step are read
// exactly where HA reads them, and anything not already in canonical form is
// refused, never folded: an entity id is `domain.object_id` in lower case, or
// exactly `all` or `none`; an area, device, floor or label id is a plain lower-case
// id. Every rule after this reads only the canonical lists.
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/
const PLAIN_ID = /^[a-z0-9_]{1,64}$/
const LIST_OF = { entity_id: 'entityIds', area_id: 'areaIds', device_id: 'deviceIds', floor_id: 'floorIds', label_id: 'labelIds' }

/**
 * The targets named across `sources` (objects HA reads target keys from), as
 * `{ entityIds, areaIds, deviceIds, floorIds, labelIds }`, or a 400 for any
 * spelling that is not canonical or an entity outside the call's domain.
 */
export function canonicalTargets(domain, sources) {
  const out = { entityIds: [], areaIds: [], deviceIds: [], floorIds: [], labelIds: [] }
  const want = TARGET_DOMAIN[domain] || domain
  for (const source of sources) {
    for (const key of TARGET_KEYS) {
      if (!Object.hasOwn(source, key)) continue
      const list = Array.isArray(source[key]) ? source[key] : [source[key]]
      if (!list.length || list.length > 100) refuse(`${key} must name 1 to 100 ids`, 'bad_request')
      for (const v of list) {
        if (typeof v !== 'string') refuse(`${key} holds something that is not an id`, 'bad_request')
        if (key === 'entity_id') {
          if (v !== 'all' && v !== 'none') {
            if (!ENTITY_ID.test(v)) refuse(`"${v.slice(0, 80)}" is not a plain entity id: lower-case domain.object_id, with no spaces, commas, templates or registry ids`, 'bad_request')
            if (!v.startsWith(`${want}.`)) refuse(`${domain} calls can only target ${want}.* entities, not ${v}`)
          }
        } else if (!PLAIN_ID.test(v)) {
          refuse(`"${v.slice(0, 80)}" is not a plain ${key.replace('_id', '')} id: lower-case letters, digits and _, no templates`, 'bad_request')
        }
        out[LIST_OF[key]].push(v)
      }
    }
  }
  return out
}

// Calls in these domains must name their entities: Totem's alarm automations, ring
// script and helpers live in automation, script and input_text, and a button may be
// an admin one, so an area, device, floor or label target could reach what a name
// check cannot see.
const NAMED_ONLY = new Set(['automation', 'script', 'input_text', 'button'])
const NON_ENTITY_KEYS = ['area_id', 'device_id', 'floor_id', 'label_id']
// `entity_id: all` only where "every one" is a plain switch-like command.
const ALL_ALLOWED = { light: TOGGLE, switch: TOGGLE, media_player: TOGGLE }

/** Entities Totem's own machinery owns, by name; the service adds what HA's registry knows (entityRule). */
export function reservedByName(entityId) {
  if (/^automation\.totem_alarm_/.test(entityId)) return `${entityId} is an alarm automation, which the alarm engine owns`
  if (/^script\.totem_alarm_/.test(entityId)) return `${entityId} is the alarm engine's ring script, which only an alarm starts`
  if (/^input_text\.totem_/.test(entityId)) return `${entityId} is Totem's own helper, which only Totem writes`
  return null
}

/** A service Totem's machinery owns: the ring script called by its own name. */
export function reservedService(domain, service) {
  if (domain === 'script' && /^totem_alarm_/.test(service)) return `script.${service} is the alarm engine's ring script, which only an alarm starts`
  return null
}

/**
 * The entity rules every call and every automation step passes, on the canonical
 * lists. `entityRule(domain, service, entityId)` returns a reason to refuse one
 * entity, or null.
 */
function checkEntities(domain, service, targets, entityRule) {
  const ids = targets.entityIds
  // A script called by its own name takes no target (its fields are data); only
  // script.turn_on/turn_off/toggle choose scripts by target.
  if (NAMED_ONLY.has(domain) && service !== 'reload' && (domain !== 'script' || TOGGLE.includes(service))) {
    for (const key of NON_ENTITY_KEYS) if (targets[LIST_OF[key]].length) refuse(`${domain} calls must name their entities; ${key} is not allowed`)
    if (!ids.filter((id) => id !== 'none').length) refuse(`${domain}.${service} must name its entities in entity_id`)
  }
  if (ids.includes('all') && !(ALL_ALLOWED[domain] || []).includes(service)) refuse('entity_id: all is allowed only to switch every light, switch or media player on or off')
  for (const id of ids) {
    if (id === 'all' || id === 'none') continue
    const reason = reservedByName(id) || entityRule?.(domain, service, id)
    if (reason) refuse(reason, 'reserved')
  }
}

function refusedService(domain, service) {
  if (!Object.hasOwn(SERVICES, domain)) return `${domain}.${service} is not allowed: Totem only controls ${CONTROL_DOMAINS.join(', ')}`
  return `${domain}.${service} is not allowed: in ${domain} Totem may call ${SERVICES[domain].join(', ')}`
}

/**
 * Checks a service call and returns the body HA's REST API takes: the target's
 * fields merged into the data. Throws a 400 HomeError for anything not allowed.
 */
export function checkServiceCall({ domain, service, target, data }: Record<string, any> = {}, { entityRule }: { entityRule?: (...args: any[]) => any } = {}) {
  if (typeof domain !== 'string' || typeof service !== 'string') refuse('domain and service must be strings', 'bad_request')
  // The one folding Totem does, once, at the door; every later check reads these.
  domain = domain.trim().toLowerCase()
  service = service.trim().toLowerCase()
  if (!NAME.test(domain) || !NAME.test(service)) refuse('domain and service must be names like light and turn_on', 'bad_request')
  if (!serviceAllowed(domain, service)) refuse(refusedService(domain, service))
  if (reservedService(domain, service)) refuse(reservedService(domain, service), 'reserved')
  if (target !== undefined && target !== null && !isPlainObject(target)) refuse('target must be an object', 'bad_request')
  if (data !== undefined && data !== null && !isPlainObject(data)) refuse('data must be an object', 'bad_request')
  refuseTemplateKeys(data, 'data')
  refuseTemplateKeys(target, 'target')
  for (const key of Object.keys(target || {})) if (!TARGET_KEYS.includes(key)) refuse(`target takes only ${TARGET_KEYS.join(', ')}`, 'bad_request')
  const targets = canonicalTargets(domain, [data || {}, target || {}])
  checkEntities(domain, service, targets, entityRule)
  const noise = noiseSearchRefusal(domain, service, data)
  if (noise) refuse(noise, 'local_brown_noise')
  // HA's REST API takes the targets in the body: exactly the canonical lists checked.
  const body = { ...(data || {}) }
  for (const [key, list] of Object.entries(LIST_OF)) {
    delete body[key]
    if (targets[list].length) body[key] = targets[list].length === 1 ? targets[list][0] : targets[list]
  }
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_DATA_BYTES) refuse('data is too large', 'bad_request')
  return { domain, service, body, targets }
}

// ---- automations ------------------------------------------------------------

/** HA's automation config ids: what its own editor makes (digits) and what Totem makes (totem_…). */
export const AUTOMATION_ID = /^[A-Za-z0-9_-]{1,64}$/
/** Ids the alarm engine owns (docs/home-design.md §4); the generic automation paths refuse them. */
export const ALARM_ID_PREFIX = 'totem_alarm_'

const SERVICE_STRING = /^([a-z0-9_]+)\.([a-z0-9_]+)$/
// Device actions, by type, that are the same as an allowed service (HA's own
// device action types for these domains).
const DEVICE_TYPES = { light: [...TOGGLE, 'brightness_increase', 'brightness_decrease', 'flash'], switch: TOGGLE }
const TOP_KEYS = new Set(['alias', 'description', 'id', 'triggers', 'trigger', 'conditions', 'condition', 'actions', 'action',
  'mode', 'max', 'max_exceeded', 'variables', 'trigger_variables', 'initial_state', 'trace'])
const MAX_DEPTH = 40
const STEP_TYPES = ['delay', 'wait_template', 'condition', 'event', 'action', 'service', 'device_id', 'scene', 'repeat', 'choose',
  'wait_for_trigger', 'variables', 'stop', 'if', 'parallel', 'sequence', 'set_conversation_response', 'and', 'or', 'not']
// Condition shorthand: `{ and: [...] }` is a condition step of its own.
const SHORTHAND = ['and', 'or', 'not']

const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])

function checkTriggers(triggers, where = 'triggers', depth = 0) {
  if (depth > MAX_DEPTH) refuse('the automation is nested too deeply', 'bad_request')
  for (const t of asList(triggers)) {
    if (!isPlainObject(t)) refuse(`each of ${where} must be an object`, 'bad_request')
    // HA unwraps a `{ triggers: [...] }` item into its list: check what is inside.
    if ('triggers' in t) {
      if (Object.keys(t).some((k) => k !== 'triggers')) refuse('a trigger list item holds only its triggers', 'bad_request')
      checkTriggers(t.triggers, where, depth + 1)
      continue
    }
    if ('trigger' in t && 'platform' in t) refuse(`a trigger names its kind once, as trigger, not also as platform`, 'bad_request')
    const kind = t.trigger ?? t.platform
    if (typeof kind !== 'string') refuse(`each of ${where} names its kind as trigger: <kind>`, 'bad_request')
    if (kind.trim().toLowerCase() === 'webhook') refuse('webhook triggers are not allowed: they open the automation to anyone who can reach Home Assistant')
  }
}

// A condition runs nothing, but one written as a step (an action or an event in
// a condition list) is refused here rather than left to HA's own validation.
function checkConditions(conditions, depth) {
  if (depth > MAX_DEPTH) refuse('the automation is nested too deeply', 'bad_request')
  for (const c of asList(conditions)) {
    if (typeof c === 'string') continue // a template shorthand
    if (!isPlainObject(c)) refuse('each condition must be an object', 'bad_request')
    if ('action' in c || 'service' in c || 'event' in c || 'service_template' in c) refuse('a condition cannot call a service or fire an event')
    if ('conditions' in c) checkConditions(c.conditions, depth + 1)
    for (const key of SHORTHAND) if (key in c) checkConditions(c[key], depth + 1)
  }
}

// What a service step may carry (HA's service step schema, less `data_template`
// and `service_template`, which take templates where a target can hide).
const SERVICE_STEP_KEYS = new Set(['alias', 'enabled', 'continue_on_error', 'action', 'service', 'entity_id', 'data', 'target', 'response_variable', 'metadata', 'note'])

function serviceStep(step, entityRule) {
  const value = step.action ?? step.service
  if (typeof value !== 'string') refuse('a service step names its service as a string', 'bad_request')
  const m = SERVICE_STRING.exec(value)
  if (!m) refuse(`"${value.slice(0, 80)}" is not a plain domain.service name; templated services are not allowed`)
  const [, domain, service] = m
  if (!serviceAllowed(domain, service)) refuse(`the automation calls ${domain}.${service}, which Totem may not call (${refusedService(domain, service)})`)
  if (reservedService(domain, service)) refuse(reservedService(domain, service), 'reserved')
  const unknown = Object.keys(step).filter((k) => !SERVICE_STEP_KEYS.has(k))
  if (unknown.length) refuse(`a service step takes only ${[...SERVICE_STEP_KEYS].join(', ')}, not ${unknown.slice(0, 3).join(', ')}`, 'bad_request')
  refuseTemplateKeys(step, 'a service step')
  if ('data' in step && !isPlainObject(step.data)) refuse('a step\'s data must be an object, not a template', 'bad_request')
  if ('target' in step && !isPlainObject(step.target)) refuse('a step\'s target must be an object, not a template', 'bad_request')
  for (const key of Object.keys(step.target || {})) if (!TARGET_KEYS.includes(key)) refuse(`target takes only ${TARGET_KEYS.join(', ')}`, 'bad_request')
  // Its targets, everywhere HA reads them: the step's own entity_id, data and target.
  const own = 'entity_id' in step ? { entity_id: step.entity_id } : {}
  const targets = canonicalTargets(domain, [own, step.data || {}, step.target || {}])
  checkEntities(domain, service, targets, entityRule)
  const noise = noiseSearchRefusal(domain, service, step.data)
  if (noise) refuse(noise, 'local_brown_noise')
}

/** One action step, by the type HA would give it (homeassistant.helpers.config_validation.determine_script_action). */
function checkStep(step, depth, entityRule) {
  if (depth > MAX_DEPTH) refuse('the automation is nested too deeply', 'bad_request')
  if (!isPlainObject(step)) refuse('each action must be an object', 'bad_request')
  const seq = (v) => { for (const s of asList(v)) checkStep(s, depth + 1, entityRule) }
  if ('service_template' in step) refuse('service_template is not allowed: name the service plainly')
  // One type per step, so HA cannot read a step as a type this check did not.
  // A device condition carries a device_id; it is still a condition.
  const types = new Set(STEP_TYPES.filter((k) => k in step).map((k) => (k === 'service' ? 'action' : SHORTHAND.includes(k) ? 'condition' : k)))
  if (types.has('condition')) types.delete('device_id')
  if (types.size > 1) refuse(`a step has one type, not ${[...types].join(' and ')}`, 'bad_request')
  if ('delay' in step || 'wait_template' in step || 'stop' in step || 'set_conversation_response' in step) return
  if ('condition' in step || SHORTHAND.some((k) => k in step)) return checkConditions([step], depth)
  if ('event' in step) refuse('event steps are not allowed in an automation written through Totem: an event can call services or stop Home Assistant')
  if ('action' in step || 'service' in step) {
    if ('action' in step && 'service' in step) refuse('a step names its service once, as action', 'bad_request')
    return serviceStep(step, entityRule)
  }
  if ('device_id' in step) {
    const types = Object.hasOwn(DEVICE_TYPES, step.domain) ? DEVICE_TYPES[step.domain] : null
    if (!types || !types.includes(step.type)) refuse(`a ${String(step.domain || 'device')} ${String(step.type || '')} device action is not allowed; use a service step Totem may call`)
    return
  }
  if ('scene' in step) {
    if (typeof step.scene !== 'string' || !/^scene\.[a-z0-9_]+$/.test(step.scene)) refuse('a scene step names one scene, scene.<name>', 'bad_request')
    return
  }
  if ('repeat' in step) {
    if (!isPlainObject(step.repeat)) refuse('repeat must be an object', 'bad_request')
    checkConditions(step.repeat.while, depth + 1)
    checkConditions(step.repeat.until, depth + 1)
    return seq(step.repeat.sequence)
  }
  if ('choose' in step) {
    for (const option of asList(step.choose)) {
      if (!isPlainObject(option)) refuse('each choose option must be an object', 'bad_request')
      checkConditions(option.conditions, depth + 1)
      seq(option.sequence)
    }
    return seq(step.default)
  }
  if ('wait_for_trigger' in step) return checkTriggers(step.wait_for_trigger, 'wait_for_trigger', depth + 1)
  if ('variables' in step) return
  if ('if' in step) {
    checkConditions(step.if, depth + 1)
    seq(step.then)
    return seq(step.else)
  }
  if ('parallel' in step) return seq(step.parallel)
  if ('sequence' in step) return seq(step.sequence)
  refuse(`an action of an unknown type (${Object.keys(step).slice(0, 5).join(', ') || 'empty'}) is not allowed`)
}

/** The one spelling a config uses for a key (`triggers` or `trigger`); both at once is refused. */
function oneOf(config, plural, singular) {
  if (plural in config && singular in config) refuse(`use ${plural} or ${singular}, not both`, 'bad_request')
  return config[plural] ?? config[singular]
}

/**
 * Checks an automation config before it is written: known top-level keys only, an
 * alias, at least one trigger (no webhooks), and actions whose every step passes
 * (checkStep). HA checks the rest and answers 400 with its reason. Returns the config to send.
 */
export function checkAutomationConfig(config, { entityRule }: { entityRule?: (...args: any[]) => any } = {}) {
  if (!isPlainObject(config)) refuse('config must be an object', 'bad_request')
  if ('use_blueprint' in config) refuse('blueprint automations are not allowed: their actions come from the blueprint, which Totem cannot check')
  const unknown = Object.keys(config).filter((k) => !TOP_KEYS.has(k))
  if (unknown.length) refuse(`unknown automation keys: ${unknown.slice(0, 5).join(', ')}`, 'bad_request')
  if (Buffer.byteLength(JSON.stringify(config)) > 64 * 1024) refuse('config is too large', 'bad_request')
  const alias = typeof config.alias === 'string' ? config.alias.trim() : ''
  if (!alias || alias.length > 200) refuse('config.alias must be a name of 1 to 200 characters', 'bad_request')
  const triggers = oneOf(config, 'triggers', 'trigger')
  checkConditions(oneOf(config, 'conditions', 'condition'), 0)
  const actions = oneOf(config, 'actions', 'action')
  if (!asList(triggers).length) refuse('config.triggers must hold at least one trigger', 'bad_request')
  if (!asList(actions).length) refuse('config.actions must hold at least one action', 'bad_request')
  checkTriggers(triggers)
  for (const step of asList(actions)) checkStep(step, 0, entityRule)
  return { ...config, alias }
}
