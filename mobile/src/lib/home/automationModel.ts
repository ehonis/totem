// The automations editor's model: an HA automation read into rows the friendly
// editor can show, and written back without losing anything it did not show.
//
// The rule that keeps unknown keys safe: a row the owner has not touched is written
// back exactly as it was read (`raw`), and a touched row is its `raw` with only the
// edited keys set over it. Steps the friendly editor does not know (choose, if,
// templates, notify, …) are `other` rows: shown, movable, removable, edited only in
// the raw view. Top-level keys it does not know (variables, max, trace, …) ride
// along in `base`. Each list keeps the spelling it was read with (`trigger` or
// `triggers`, `platform` or `trigger`, `service` or `action`): the bridge takes one
// spelling of each and HA reads both.
import type { HomeAutomationConfig } from './types'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)))

let seq = 0
const uid = () => `r${++seq}`

// ---- the rows ----

export type TriggerFields =
  | { kind: 'time'; at: string }
  | { kind: 'sun'; event: 'sunrise' | 'sunset'; offsetMin: number }
  | { kind: 'state'; entities: string[]; to: string; from: string }
  | { kind: 'device'; type: string; entities: string[]; domain: string }
  | { kind: 'other' }

export type ConditionFields =
  | { kind: 'time'; after: string; before: string; weekdays: string[] }
  | { kind: 'state'; entities: string[]; state: string }
  | { kind: 'other' }

export type ActionFields =
  | { kind: 'light'; service: 'turn_on' | 'turn_off' | 'toggle'; entities: string[]; brightness: number | null; kelvin: number | null }
  | { kind: 'scene'; scene: string }
  | { kind: 'media'; service: MediaService; entities: string[]; volume: number | null; content: string }
  | { kind: 'announce'; entities: string[]; message: string }
  | { kind: 'delay'; seconds: number }
  | { kind: 'other' }

export const MEDIA_SERVICES = ['media_play', 'media_pause', 'media_stop', 'volume_set', 'play_media'] as const
export type MediaService = typeof MEDIA_SERVICES[number]

export type Row<F> = { uid: string; raw: unknown; fields: F; dirty: boolean }
export type TriggerRow = Row<TriggerFields>
export type ConditionRow = Row<ConditionFields>
export type ActionRow = Row<ActionFields>

type ListKey = 'triggers' | 'conditions' | 'actions'
type ListState = { key: string; single: boolean; touched: boolean; present: boolean }

export type AutomationModel = {
  alias: string
  description: string
  mode: string
  triggers: TriggerRow[]
  conditions: ConditionRow[]
  actions: ActionRow[]
  /** The config as read, for every key the editor does not own. */
  base: HomeAutomationConfig
  lists: Record<ListKey, ListState>
}

export const MODES = ['single', 'restart', 'queued', 'parallel'] as const
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const

// ---- reading ----

const TIME = /^\d{1,2}:\d{2}(:\d{2})?$/
const OFFSET = /^([+-])?(\d{1,2}):(\d{2})(?::(\d{2}))?$/

/** One or more entity ids, as HA writes them: a string or a list of strings. */
function entityList(v: unknown): string[] | null {
  if (typeof v === 'string' && v) return [v]
  if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x)) return v as string[]
  return null
}

/** Where a step names its entities: `target.entity_id`, else a top-level `entity_id`. Null if it targets areas or devices. */
function stepEntities(raw: Obj): string[] | null {
  const target = raw.target
  if (target !== undefined) {
    if (!isObj(target) || Object.keys(target).some((k) => k !== 'entity_id')) return null
    return entityList(target.entity_id)
  }
  return entityList(raw.entity_id)
}

const optString = (v: unknown) => (v === undefined ? '' : typeof v === 'string' ? v : null)
const optNumber = (v: unknown) => (v === undefined ? null : typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function parseOffset(v: unknown): number | null {
  if (v === undefined) return 0
  if (typeof v !== 'string') return null
  const m = OFFSET.exec(v)
  if (!m) return null
  const minutes = Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number(m[4]) / 60 : 0)
  if (m[4] && Number(m[4]) % 60) return null // seconds the minute field cannot show
  return m[1] === '-' ? -minutes : minutes
}

// A row is a form row only when the form shows every key it has. Anything more
// (`for`, `attribute`, `not_to`, `match`, `enabled: false`, a light's `rgb_color`, …)
// would be hidden or misdescribed by the form, so that row is `other`: shown as its
// config and edited in the raw view.
const only = (raw: Obj, keys: string[]) => Object.keys(raw).every((k) => keys.includes(k))
const TRIGGER_KEYS = ['trigger', 'platform', 'id', 'alias']

export function readTrigger(raw: unknown): TriggerFields {
  if (!isObj(raw)) return { kind: 'other' }
  const type = raw.trigger ?? raw.platform
  if (type === 'time' && typeof raw.at === 'string' && TIME.test(raw.at) && only(raw, [...TRIGGER_KEYS, 'at'])) {
    return { kind: 'time', at: raw.at }
  }
  if (type === 'sun' && (raw.event === 'sunrise' || raw.event === 'sunset') && only(raw, [...TRIGGER_KEYS, 'event', 'offset'])) {
    const offsetMin = parseOffset(raw.offset)
    if (offsetMin !== null) return { kind: 'sun', event: raw.event, offsetMin }
  }
  if (type === 'state' && only(raw, [...TRIGGER_KEYS, 'entity_id', 'to', 'from'])) {
    const entities = entityList(raw.entity_id)
    const to = optString(raw.to)
    const from = optString(raw.from)
    if (entities && to !== null && from !== null) return { kind: 'state', entities, to, from }
  }
  if (type === 'device' && typeof raw.device_id === 'string' && typeof raw.type === 'string' && typeof raw.domain === 'string'
    && only(raw, [...TRIGGER_KEYS, 'device_id', 'domain', 'entity_id', 'type', 'metadata'])) {
    return { kind: 'device', type: raw.type, domain: raw.domain, entities: entityList(raw.entity_id) ?? [] }
  }
  return { kind: 'other' }
}

export function readCondition(raw: unknown): ConditionFields {
  if (!isObj(raw)) return { kind: 'other' }
  if (raw.condition === 'time' && only(raw, ['condition', 'alias', 'after', 'before', 'weekday'])) {
    const after = optString(raw.after)
    const before = optString(raw.before)
    const weekdays = raw.weekday === undefined ? [] : entityList(raw.weekday)
    const timeOk = (s: string | null) => s !== null && (s === '' || TIME.test(s))
    if (timeOk(after) && timeOk(before) && weekdays && weekdays.every((d) => (WEEKDAYS as readonly string[]).includes(d))) {
      return { kind: 'time', after: after!, before: before!, weekdays }
    }
  }
  if (raw.condition === 'state' && typeof raw.state === 'string' && only(raw, ['condition', 'alias', 'entity_id', 'state'])) {
    const entities = entityList(raw.entity_id)
    if (entities) return { kind: 'state', entities, state: raw.state }
  }
  return { kind: 'other' }
}

function readDelay(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  if (typeof v === 'string' && /^\d{1,2}:\d{2}(:\d{2})?$/.test(v)) {
    const [h, m, s = '0'] = v.split(':')
    return Number(h) * 3600 + Number(m) * 60 + Number(s)
  }
  if (isObj(v) && only(v, ['hours', 'minutes', 'seconds']) && Object.values(v).every((x) => typeof x === 'number' && x >= 0)) {
    return Number(v.hours ?? 0) * 3600 + Number(v.minutes ?? 0) * 60 + Number(v.seconds ?? 0)
  }
  return null
}

/** Keys a step may carry that the form leaves alone and that change nothing it shows. */
const STEP_KEYS = ['alias', 'continue_on_error']

export function readAction(raw: unknown): ActionFields {
  if (!isObj(raw)) return { kind: 'other' }
  if ('delay' in raw && only(raw, ['delay', ...STEP_KEYS])) {
    const seconds = readDelay(raw.delay)
    if (seconds !== null) return { kind: 'delay', seconds }
  }
  if (typeof raw.scene === 'string' && only(raw, ['scene', ...STEP_KEYS])) return { kind: 'scene', scene: raw.scene }
  const call = raw.action ?? raw.service
  if (typeof call !== 'string' || !only(raw, ['action', 'service', 'target', 'entity_id', 'data', 'metadata', ...STEP_KEYS])) return { kind: 'other' }
  const [domain, service] = call.split('.')
  const data = raw.data === undefined ? {} : raw.data
  if (!isObj(data)) return { kind: 'other' }
  if (domain === 'scene' && service === 'turn_on') {
    const entities = stepEntities(raw)
    if (entities?.length === 1 && !Object.keys(data).length) return { kind: 'scene', scene: entities[0] }
  }
  if (domain === 'light' && (service === 'turn_on' || service === 'turn_off' || service === 'toggle')) {
    const entities = stepEntities(raw)
    const brightness = optNumber(data.brightness_pct)
    const kelvin = optNumber(data.color_temp_kelvin)
    if (entities && only(data, ['brightness_pct', 'color_temp_kelvin', 'transition']) && brightness !== undefined && kelvin !== undefined) return { kind: 'light', service, entities, brightness, kelvin }
  }
  if (domain === 'media_player' && (MEDIA_SERVICES as readonly string[]).includes(service)) {
    const entities = stepEntities(raw)
    const level = optNumber(data.volume_level)
    const content = optString(data.media_content_id)
    if (entities && only(data, ['volume_level', 'media_content_id', 'media_content_type']) && level !== undefined && content !== null) {
      return { kind: 'media', service: service as MediaService, entities, volume: level === null ? null : Math.round(level * 100), content }
    }
  }
  if (domain === 'assist_satellite' && service === 'announce') {
    const entities = stepEntities(raw)
    const message = optString(data.message)
    if (entities && only(data, ['message']) && message !== null) return { kind: 'announce', entities, message }
  }
  return { kind: 'other' }
}

function readList(config: Obj, plural: ListKey): { rows: unknown[]; state: ListState } {
  const singular = plural.slice(0, -1)
  const key = plural in config ? plural : singular in config ? singular : plural
  const value = config[key]
  const present = key in config
  const single = present && value !== undefined && !Array.isArray(value)
  const rows = !present || value == null ? [] : Array.isArray(value) ? value : [value]
  return { rows, state: { key, single, touched: false, present } }
}

/** Read an automation's config into the editor's model. */
export function readAutomation(config: HomeAutomationConfig): AutomationModel {
  const base = clone(config)
  const t = readList(base, 'triggers')
  const c = readList(base, 'conditions')
  const a = readList(base, 'actions')
  const row = <F,>(raw: unknown, read: (r: unknown) => F): Row<F> => ({ uid: uid(), raw, fields: read(raw), dirty: false })
  return {
    alias: typeof base.alias === 'string' ? base.alias : '',
    description: typeof base.description === 'string' ? base.description : '',
    mode: typeof base.mode === 'string' ? base.mode : 'single',
    triggers: t.rows.map((r) => row(r, readTrigger)),
    conditions: c.rows.map((r) => row(r, readCondition)),
    actions: a.rows.map((r) => row(r, readAction)),
    base,
    lists: { triggers: t.state, conditions: c.state, actions: a.state },
  }
}

/** A new automation's model. */
export function blankAutomation(): AutomationModel {
  return readAutomation({ alias: '', description: '', triggers: [], conditions: [], actions: [], mode: 'single' })
}

// ---- writing ----

/** An entity list written the way HA reads it: one id as a string unless it was a list. */
function entitiesOut(list: string[], before: unknown) {
  return list.length === 1 && !Array.isArray(before) ? list[0] : list.slice()
}

function setOrDelete(o: Obj, key: string, value: unknown) {
  if (value === '' || value === null || value === undefined) delete o[key]
  else o[key] = value
}

/** Write a step's entities where it named them (a top-level `entity_id` stays top-level). */
function setStepEntities(o: Obj, list: string[]) {
  if (!('target' in o) && 'entity_id' in o) { o.entity_id = entitiesOut(list, o.entity_id); return }
  const target = isObj(o.target) ? o.target : {}
  target.entity_id = entitiesOut(list, target.entity_id)
  o.target = target
}

const pad = (n: number) => String(Math.floor(n)).padStart(2, '0')
export const hms = (seconds: number) => `${pad(seconds / 3600)}:${pad((seconds % 3600) / 60)}:${pad(seconds % 60)}`
const offsetOut = (min: number) => `${min < 0 ? '-' : ''}${hms(Math.abs(min) * 60)}`
const timeOut = (s: string) => (/^\d{1,2}:\d{2}$/.test(s) ? `${s}:00` : s)

export function writeTrigger(row: TriggerRow): unknown {
  if (!row.dirty || row.fields.kind === 'other') return row.raw
  const o: Obj = isObj(row.raw) ? clone(row.raw) : {}
  const typeKey = 'platform' in o && !('trigger' in o) ? 'platform' : 'trigger'
  const f = row.fields
  o[typeKey] = f.kind
  if (f.kind === 'time') o.at = timeOut(f.at)
  if (f.kind === 'sun') { o.event = f.event; setOrDelete(o, 'offset', f.offsetMin ? offsetOut(f.offsetMin) : null) }
  if (f.kind === 'state') { o.entity_id = entitiesOut(f.entities, o.entity_id); setOrDelete(o, 'to', f.to); setOrDelete(o, 'from', f.from) }
  if (f.kind === 'device') o.type = f.type
  return o
}

export function writeCondition(row: ConditionRow): unknown {
  if (!row.dirty || row.fields.kind === 'other') return row.raw
  const o: Obj = isObj(row.raw) ? clone(row.raw) : {}
  const f = row.fields
  o.condition = f.kind
  if (f.kind === 'time') {
    setOrDelete(o, 'after', f.after ? timeOut(f.after) : '')
    setOrDelete(o, 'before', f.before ? timeOut(f.before) : '')
    const days = WEEKDAYS.filter((d) => f.weekdays.includes(d))
    setOrDelete(o, 'weekday', days.length ? (days.length === 1 && typeof o.weekday === 'string' ? days[0] : days) : null)
  }
  if (f.kind === 'state') { o.entity_id = entitiesOut(f.entities, o.entity_id); o.state = f.state }
  return o
}

export function writeAction(row: ActionRow): unknown {
  if (!row.dirty || row.fields.kind === 'other') return row.raw
  const o: Obj = isObj(row.raw) ? clone(row.raw) : {}
  const f = row.fields
  const callKey = 'service' in o && !('action' in o) ? 'service' : 'action'
  const data = (): Obj => {
    const d = isObj(o.data) ? o.data : {}
    o.data = d
    return d
  }
  const tidyData = () => { if (isObj(o.data) && !Object.keys(o.data).length) delete o.data }
  if (f.kind === 'delay') {
    o.delay = isObj(o.delay)
      ? Object.fromEntries(Object.entries({ hours: Math.floor(f.seconds / 3600), minutes: Math.floor((f.seconds % 3600) / 60), seconds: f.seconds % 60 }).filter(([, v]) => v))
      : typeof o.delay === 'number' ? f.seconds : hms(f.seconds)
    if (isObj(o.delay) && !Object.keys(o.delay).length) o.delay = { seconds: 0 }
    return o
  }
  if (f.kind === 'scene') {
    if ('scene' in o) { o.scene = f.scene; return o }
    o[callKey] = 'scene.turn_on'
    setStepEntities(o, [f.scene])
    return o
  }
  if (f.kind === 'light') {
    o[callKey] = `light.${f.service}`
    setStepEntities(o, f.entities)
    const d = data()
    setOrDelete(d, 'brightness_pct', f.service === 'turn_on' ? f.brightness : null)
    setOrDelete(d, 'color_temp_kelvin', f.service === 'turn_on' ? f.kelvin : null)
    tidyData()
    return o
  }
  if (f.kind === 'media') {
    o[callKey] = `media_player.${f.service}`
    setStepEntities(o, f.entities)
    const d = data()
    setOrDelete(d, 'volume_level', f.service === 'volume_set' && f.volume !== null ? Math.round(f.volume) / 100 : null)
    setOrDelete(d, 'media_content_id', f.service === 'play_media' ? f.content : '')
    if (f.service === 'play_media') d.media_content_type = typeof d.media_content_type === 'string' ? d.media_content_type : 'music'
    else delete d.media_content_type
    tidyData()
    return o
  }
  if (f.kind === 'announce') {
    o[callKey] = 'assist_satellite.announce'
    setStepEntities(o, f.entities)
    setOrDelete(data(), 'message', f.message)
    tidyData()
    return o
  }
  return o
}

function writeList(out: Obj, state: ListState, plural: ListKey, values: unknown[]) {
  const singular = plural.slice(0, -1)
  if (!state.touched) return // as read, value and spelling
  delete out[singular]
  delete out[plural]
  if (!values.length && !state.present) return
  out[state.key] = values
}

/** Write the model back as HA's config. A model read and not touched writes back what was read. */
export function writeAutomation(model: AutomationModel): HomeAutomationConfig {
  const out: Obj = clone(model.base)
  out.alias = model.alias
  if (model.description) out.description = model.description
  else if ('description' in model.base) out.description = ''
  if (model.mode !== (model.base.mode ?? 'single')) out.mode = model.mode
  const touched = (k: ListKey, rows: { dirty: boolean }[]) => model.lists[k].touched || rows.some((r) => r.dirty)
  writeList(out, { ...model.lists.triggers, touched: touched('triggers', model.triggers) }, 'triggers', model.triggers.map(writeTrigger))
  writeList(out, { ...model.lists.conditions, touched: touched('conditions', model.conditions) }, 'conditions', model.conditions.map(writeCondition))
  writeList(out, { ...model.lists.actions, touched: touched('actions', model.actions) }, 'actions', model.actions.map(writeAction))
  return out as HomeAutomationConfig
}

// ---- editing ----

export function editRow<F>(rows: Row<F>[], uidOf: string, fields: F): Row<F>[] {
  return rows.map((r) => (r.uid === uidOf ? { ...r, fields, dirty: true } : r))
}

export function newRow<F>(fields: F): Row<F> {
  return { uid: uid(), raw: undefined, fields, dirty: true }
}

/** Mark a list as changed (a row added, removed or moved). */
export function touch(model: AutomationModel, key: ListKey, rows: Row<unknown>[]): AutomationModel {
  return { ...model, [key]: rows, lists: { ...model.lists, [key]: { ...model.lists[key], touched: true } } }
}

export function moveRow<T>(rows: T[], from: number, to: number): T[] {
  if (to < 0 || to >= rows.length) return rows
  const next = rows.slice()
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

// ---- the raw view ----

/** Parse the raw view's text. Errors are sentences for the owner. */
export function parseRaw(text: string): { config: HomeAutomationConfig } | { error: string } {
  let value: unknown
  try { value = JSON.parse(text) } catch (e) { return { error: `Not valid JSON: ${(e as Error).message}` } }
  if (!isObj(value)) return { error: 'The automation must be a JSON object, { … }.' }
  if (typeof value.alias !== 'string' || !value.alias.trim()) return { error: 'It needs an "alias": the automation\'s name.' }
  return { config: value as HomeAutomationConfig }
}

/** How many steps the friendly editor shows but cannot edit. */
export const otherCount = (m: AutomationModel) =>
  [...m.triggers, ...m.conditions, ...m.actions].filter((r) => (r.fields as { kind: string }).kind === 'other').length

// ---- removing a row, and Undo ----

/** A removed row and the row it followed (null: it was first), so Undo puts it back by neighbour. */
export type Removed<F> = { row: Row<F>; after: string | null }

export function removeRow<F>(rows: Row<F>[], uidOf: string): { rows: Row<F>[]; removed: Removed<F> | null } {
  const at = rows.findIndex((r) => r.uid === uidOf)
  if (at < 0) return { rows, removed: null }
  return { rows: rows.filter((_, i) => i !== at), removed: { row: rows[at], after: at ? rows[at - 1].uid : null } }
}

/**
 * Put a removed row back after the row it followed, wherever that row is now. If its
 * neighbour has gone too, it goes first when it was first, else last. Never twice.
 */
export function restoreRow<F>(rows: Row<F>[], removed: Removed<F>): Row<F>[] {
  if (rows.some((r) => r.uid === removed.row.uid)) return rows
  const next = rows.slice()
  if (removed.after === null) { next.unshift(removed.row); return next }
  const at = next.findIndex((r) => r.uid === removed.after)
  next.splice(at < 0 ? next.length : at + 1, 0, removed.row)
  return next
}

const mins = (n: number) => `${Math.abs(n)} min`
const time = (s: string) => s.replace(/^(\d{1,2}:\d{2}):00$/, '$1')
const duration = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return [h && `${h} h`, m && `${m} min`, (r || (!h && !m)) && `${r} s`].filter(Boolean).join(' ')
}
const SERVICE_WORDS: Record<string, string> = { turn_on: 'on', turn_off: 'off', toggle: 'toggle', media_play: 'play', media_pause: 'pause', media_stop: 'stop', volume_set: 'volume', play_media: 'play' }

/** A row in a few words, for the toast that offers Undo: "Wait 30 s", "At 07:00", "Lights on: Desk lamp". */
export function describeRow(fields: TriggerFields | ConditionFields | ActionFields, nameOf: (id: string) => string = (id) => id): string {
  const names = (ids: string[]) => ids.map(nameOf).join(', ')
  switch (fields.kind) {
    case 'time':
      if ('at' in fields) return `At ${time(fields.at)}`
      if (fields.after && fields.before) return `${time(fields.after)}–${time(fields.before)}`
      return fields.after ? `After ${time(fields.after)}` : fields.before ? `Before ${time(fields.before)}` : 'Time window'
    case 'sun':
      return fields.offsetMin ? `${mins(fields.offsetMin)} ${fields.offsetMin < 0 ? 'before' : 'after'} ${fields.event}` : `At ${fields.event}`
    case 'state':
      if ('to' in fields) return `When ${names(fields.entities) || 'something'} changes${fields.to ? ` to ${fields.to}` : ''}`
      return `If ${names(fields.entities) || 'something'} is ${fields.state}`
    case 'device': return `Device ${fields.type.replace(/_/g, ' ')}`
    case 'light': return `Lights ${SERVICE_WORDS[fields.service]}${fields.entities.length ? `: ${names(fields.entities)}` : ''}`
    case 'scene': return `Scene ${fields.scene ? nameOf(fields.scene) : ''}`.trim()
    case 'media': return `Media ${SERVICE_WORDS[fields.service]}${fields.entities.length ? `: ${names(fields.entities)}` : ''}`
    case 'announce': return fields.message ? `Announce "${fields.message.length > 30 ? `${fields.message.slice(0, 30)}…` : fields.message}"` : 'Announce'
    case 'delay': return `Wait ${duration(fields.seconds)}`
    default: return 'a step'
  }
}
