// The one renderer model for every Home Assistant config-flow step (docs/home.md
// § Admin): HA's serialized voluptuous `data_schema` and its selectors become a
// list of fields any client draws, with HA's English strings for labels, help,
// errors and the step's title and words. The web (FlowForm.tsx) and the iPhone app
// (features/home/admin/FlowForm.tsx) draw it; this file is shared byte for byte
// (mobile/src/lib/home/admin/flowModel.ts). Pure: no React, no DOM.
import type { AdminArea, AdminRegistry, BackupSummary, FlowAnswer, FlowStep, SchemaField, SystemStatus } from './types'

export type Option = { value: string; label: string }

type Base = {
  name: string
  label: string
  help: string | null
  required: boolean
  /** HA's error for this field, in words. */
  error: string | null
}

export type FlowField = Base & (
  | { kind: 'text'; secret: boolean; multiline: boolean; inputType: 'text' | 'email' | 'url' | 'tel' | 'number' | 'password' | 'search' | 'color' | 'date' | 'time' | 'datetime-local'; suffix: string | null; multiple: boolean }
  | { kind: 'number'; min: number | null; max: number | null; step: number | null; unit: string | null; integer: boolean; slider: boolean }
  | { kind: 'boolean' }
  | { kind: 'select'; options: Option[]; multiple: boolean; custom: boolean }
  | { kind: 'entity'; multiple: boolean; domains: string[]; integration: string | null }
  | { kind: 'area'; multiple: boolean }
  | { kind: 'device'; multiple: boolean; integration: string | null; manufacturer: string | null; model: string | null }
  | { kind: 'duration'; days: boolean }
  | { kind: 'location'; radius: boolean }
  | { kind: 'constant'; value: unknown }
  | { kind: 'section'; fields: FlowField[]; expanded: boolean }
  /** A selector this renderer does not know: a text field, with a note saying so. */
  | { kind: 'unknown'; selector: string }
)

export type FlowValues = Record<string, unknown>
export type Link = { text: string; url: string }
export type StepText = { title: string; description: string; links: Link[] }

export type FlowView =
  | { kind: 'form'; text: StepText; fields: FlowField[]; baseError: string | null; lastStep: boolean }
  | { kind: 'menu'; text: StepText; options: Option[] }
  | { kind: 'external'; text: StepText; url: string | null }
  | { kind: 'progress'; text: StepText }
  | { kind: 'done'; text: StepText; entryTitle: string | null }
  | { kind: 'abort'; text: StepText; reason: string }
  | { kind: 'unknown'; text: StepText; type: string }

// Words HA's field names use, spelled as people write them.
const CAPS: Record<string, string> = { api: 'API', url: 'URL', ip: 'IP', id: 'ID', ssl: 'SSL', mqtt: 'MQTT', tcp: 'TCP', usb: 'USB', mac: 'MAC', pin: 'PIN', http: 'HTTP', https: 'HTTPS', oauth: 'OAuth', ha: 'HA' }

/** `api_key` → "API key": a field or reason with no string of its own. */
export function humanize(name: string): string {
  const words = String(name).split(/[_\s]+/).filter(Boolean).map((w) => CAPS[w.toLowerCase()] ?? w.toLowerCase())
  if (!words.length) return ''
  const first = words[0]
  words[0] = CAPS[first.toLowerCase()] ? first : first.charAt(0).toUpperCase() + first.slice(1)
  return words.join(' ')
}

/** `{name}` from HA's placeholders; one left unfilled stays as written. */
export function fillPlaceholders(text: string, placeholders: Record<string, unknown> | null | undefined): string {
  return text.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, key: string) => {
    const v = placeholders?.[key]
    return v === undefined || v === null ? whole : String(v)
  })
}

/** HA's strings are a little Markdown: links become `links`, the rest plain text. */
export function plainText(text: string): { text: string; links: Link[] } {
  const links: Link[] = []
  let out = text.replace(/\[([^\]]{1,200})\]\((https?:\/\/[^\s)]{1,500})\)/g, (_m, label: string, url: string) => {
    links.push({ text: label, url })
    return label
  })
  out = out.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/<br\s*\/?>/gi, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { text: out, links }
}

/** Text split at its `inline code`, for the clients to draw code in a monospace face. */
export function inlineParts(text: string): { text: string; code: boolean }[] {
  const parts: { text: string; code: boolean }[] = []
  const re = /`([^`\n]{1,200})`/g
  let at = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index), code: false })
    parts.push({ text: m[1], code: true })
    at = m.index + m[0].length
  }
  if (at < text.length) parts.push({ text: text.slice(at), code: false })
  return parts
}

type Ctx = { strings: Record<string, string>; domain: string; stepId: string; errors: Record<string, string>; placeholders: Record<string, unknown>; choices: Record<string, Option[]> }

const str = (ctx: Ctx, key: string): string | null => {
  const v = ctx.strings[`component.${ctx.domain}.config.${key}`]
  return typeof v === 'string' && v ? fillPlaceholders(v, ctx.placeholders) : null
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** An error code in words: the integration's own string, else HA's shared one, else the code made readable. */
export function errorText(code: string, strings: Record<string, string>, domain: string, placeholders?: Record<string, unknown>): string {
  const own = strings[`component.${domain}.config.error.${code}`] ?? strings[`component.homeassistant.config.error.${code}`]
  return own ? fillPlaceholders(own, placeholders) : humanize(code)
}

function selectOptions(raw: unknown, translationKey: string | null, ctx: Ctx): Option[] {
  const label = (value: string, fallback: string) => {
    const t = translationKey ? ctx.strings[`component.${ctx.domain}.selector.${translationKey}.options.${value}`] : null
    return t || fallback
  }
  if (Array.isArray(raw)) {
    return raw.map((o) => {
      if (Array.isArray(o)) return { value: String(o[0]), label: label(String(o[0]), String(o[1] ?? o[0])) }
      if (o && typeof o === 'object') {
        const r = o as { value?: unknown; label?: unknown }
        return { value: String(r.value), label: label(String(r.value), String(r.label ?? r.value)) }
      }
      return { value: String(o), label: label(String(o), String(o)) }
    })
  }
  if (raw && typeof raw === 'object') return Object.entries(raw as Record<string, unknown>).map(([value, l]) => ({ value, label: label(value, String(l)) }))
  return []
}

function fieldOf(f: SchemaField, ctx: Ctx, prefix: string, path = ''): FlowField {
  const name = String(f.name)
  const base: Base = {
    name,
    label: str(ctx, `${prefix}data.${name}`) ?? humanize(name),
    help: str(ctx, `${prefix}data_description.${name}`),
    required: f.required === true,
    error: ctx.errors[name] ? errorText(ctx.errors[name], ctx.strings, ctx.domain, ctx.placeholders) : null,
  }
  if (f.type === 'expandable' && Array.isArray(f.schema)) {
    const sectionPrefix = `step.${ctx.stepId}.sections.${name}.`
    return {
      ...base,
      label: str(ctx, `step.${ctx.stepId}.sections.${name}.name`) ?? humanize(name),
      help: str(ctx, `step.${ctx.stepId}.sections.${name}.description`),
      kind: 'section',
      expanded: f.expanded === true,
      fields: f.schema.map((inner) => fieldOf(inner, ctx, sectionPrefix, `${path}${name}.`)),
    }
  }
  const selector = f.selector && typeof f.selector === 'object' ? Object.keys(f.selector)[0] : null
  if (selector) {
    const o = (f.selector?.[selector] ?? {}) as Record<string, unknown>
    const multiple = o.multiple === true
    switch (selector) {
      case 'text': {
        const t = text(o.type) ?? 'text'
        const allowed = ['text', 'email', 'url', 'tel', 'number', 'password', 'search', 'color', 'date', 'time', 'datetime-local'] as const
        const inputType = (allowed as readonly string[]).includes(t) ? (t as (typeof allowed)[number]) : 'text'
        return { ...base, kind: 'text', secret: inputType === 'password', multiline: o.multiline === true, inputType, suffix: text(o.suffix), multiple }
      }
      case 'number':
        return { ...base, kind: 'number', min: num(o.min), max: num(o.max), step: o.step === 'any' ? null : num(o.step), unit: text(o.unit_of_measurement), integer: Number.isInteger(num(o.step) ?? 0.5) && num(o.step) !== null, slider: o.mode === 'slider' }
      case 'boolean':
        return { ...base, kind: 'boolean' }
      case 'select':
        return { ...base, kind: 'select', options: selectOptions(o.options, text(o.translation_key), ctx), multiple, custom: o.custom_value === true }
      case 'entity': {
        const filters = ([] as unknown[]).concat(o.filter ?? [])
        const domains = new Set<string>()
        let integration: string | null = null
        for (const flt of filters) {
          const r = (flt ?? {}) as { domain?: unknown; integration?: unknown }
          for (const d of ([] as unknown[]).concat(r.domain ?? [])) if (typeof d === 'string') domains.add(d)
          if (typeof r.integration === 'string') integration = r.integration
        }
        for (const d of ([] as unknown[]).concat(o.domain ?? [])) if (typeof d === 'string') domains.add(d)
        if (typeof o.integration === 'string') integration = o.integration
        return { ...base, kind: 'entity', multiple, domains: [...domains], integration }
      }
      case 'area':
        return { ...base, kind: 'area', multiple }
      case 'device': {
        const r = (([] as unknown[]).concat(o.filter ?? [])[0] ?? o) as { integration?: unknown; manufacturer?: unknown; model?: unknown }
        return { ...base, kind: 'device', multiple, integration: text(r.integration), manufacturer: text(r.manufacturer), model: text(r.model) }
      }
      case 'duration':
        return { ...base, kind: 'duration', days: o.enable_day === true }
      case 'location':
        return { ...base, kind: 'location', radius: o.radius === true }
      case 'constant':
        return { ...base, kind: 'constant', value: o.value }
      // HA's frontend lists the ports itself; the bridge looks them up (`choices`), and a
      // typed path stays possible for a port it does not see (a network adapter).
      case 'serial_port':
        return { ...base, kind: 'select', options: ctx.choices[`${path}${name}`] ?? [], multiple: false, custom: true }
      default:
        return { ...base, kind: 'unknown', selector }
    }
  }
  // Plain voluptuous types.
  switch (f.type) {
    case 'string':
      // HA's own frontend draws any string field whose name says password as one.
      return { ...base, kind: 'text', secret: /password/i.test(name), multiline: false, inputType: /password/i.test(name) ? 'password' : 'text', suffix: null, multiple: false }
    case 'integer':
      return { ...base, kind: 'number', min: num(f.valueMin), max: num(f.valueMax), step: 1, unit: null, integer: true, slider: false }
    case 'float':
      return { ...base, kind: 'number', min: num(f.valueMin), max: num(f.valueMax), step: null, unit: null, integer: false, slider: false }
    case 'boolean':
      return { ...base, kind: 'boolean' }
    case 'select':
      return { ...base, kind: 'select', options: selectOptions(f.options, null, ctx), multiple: false, custom: false }
    case 'multi_select':
      return { ...base, kind: 'select', options: selectOptions(f.options, null, ctx), multiple: true, custom: false }
    case 'constant':
      return { ...base, kind: 'constant', value: f.value }
    default:
      return { ...base, kind: 'unknown', selector: f.type ? String(f.type) : 'unknown' }
  }
}

/** The step's fields, labelled. */
export function fieldsOf(step: FlowStep, strings: Record<string, string>): FlowField[] {
  const ctx: Ctx = { strings, domain: step.handler, stepId: step.stepId ?? '', errors: step.errors ?? {}, placeholders: step.placeholders ?? {}, choices: step.choices ?? {} }
  return (step.dataSchema ?? []).map((f) => fieldOf(f, ctx, `step.${ctx.stepId}.`))
}

function words(raw: string | null, placeholders: Record<string, unknown>): { text: string; links: Link[] } {
  return raw ? plainText(fillPlaceholders(raw, placeholders)) : { text: '', links: [] }
}

/** What a step looks like: a form, a menu, a link to open, a wait, or an end. */
export function viewOf(answer: FlowAnswer): FlowView {
  const { step, strings, integration } = answer
  const domain = step.translationDomain || step.handler
  const ph = step.placeholders ?? {}
  const get = (key: string) => strings[`component.${domain}.config.${key}`] ?? strings[`component.${step.handler}.config.${key}`] ?? null
  const stepWords = (fallbackTitle: string) => {
    const desc = words(get(`step.${step.stepId}.description`), ph)
    return { title: fillPlaceholders(get(`step.${step.stepId}.title`) ?? fallbackTitle, ph), description: desc.text, links: desc.links }
  }
  switch (step.type) {
    case 'form': {
      const base = step.errors?.base
      return { kind: 'form', text: stepWords(integration), fields: fieldsOf(step, strings), baseError: base ? errorText(base, strings, domain, ph) : null, lastStep: step.lastStep === true }
    }
    case 'menu': {
      const raw = step.menuOptions
      const ids = Array.isArray(raw) ? raw.map(String) : raw ? Object.keys(raw) : []
      const options = ids.map((id) => ({
        value: id,
        label: get(`step.${step.stepId}.menu_options.${id}`) ?? (!Array.isArray(raw) && raw ? raw[id] : null) ?? humanize(id),
      }))
      return { kind: 'menu', text: stepWords(integration), options }
    }
    case 'external':
      return { kind: 'external', text: stepWords(`Sign in to ${integration}`), url: step.url }
    case 'external_done':
    case 'progress':
    case 'progress_done': {
      const t = stepWords(integration)
      const wait = step.progressAction ? words(get(`progress.${step.progressAction}`), ph) : null
      return { kind: 'progress', text: { ...t, description: wait?.text || t.description || 'Home Assistant is working on it…', links: wait?.links.length ? wait.links : t.links } }
    }
    case 'create_entry': {
      const d = words(get('create_entry.default'), ph)
      return { kind: 'done', text: { title: `${integration} added`, description: d.text, links: d.links }, entryTitle: step.entry?.title ?? step.title ?? null }
    }
    case 'abort': {
      const reason = step.reason ?? 'aborted'
      const own = get(`abort.${reason}`) ?? strings[`component.homeassistant.config.abort.${reason}`] ?? null
      const d = own ? words(own, ph) : { text: humanize(reason), links: [] }
      return { kind: 'abort', text: { title: `Couldn't add ${integration}`, description: d.text, links: d.links }, reason }
    }
    default:
      return { kind: 'unknown', text: { title: integration, description: `Home Assistant asked for a "${step.type}" step, which Totem can't show. Finish this one in Home Assistant.`, links: [] }, type: String(step.type) }
  }
}

function defaultOf(f: SchemaField): unknown {
  if (f.description && typeof f.description === 'object' && 'suggested_value' in f.description && f.description.suggested_value !== undefined) return f.description.suggested_value
  return f.default
}

/** What each field starts with: HA's suggested value, else its default, else empty. */
export function initialValues(step: FlowStep, fields: FlowField[] = fieldsOf(step, {})): FlowValues {
  const out: FlowValues = {}
  const walk = (schema: SchemaField[], flat: FlowField[], into: FlowValues) => {
    schema.forEach((f, i) => {
      const field = flat[i]
      if (!field) return
      if (field.kind === 'section') {
        const inner: FlowValues = {}
        walk(f.schema ?? [], field.fields, inner)
        into[field.name] = inner
        return
      }
      const v = defaultOf(f)
      if (v !== undefined && v !== null) into[field.name] = v
      else if (field.kind === 'boolean') into[field.name] = false
      else if ((field.kind === 'select' || field.kind === 'entity' || field.kind === 'area' || field.kind === 'device') && field.multiple) into[field.name] = []
      else if (field.kind === 'text' && field.multiple) into[field.name] = []
    })
  }
  walk(step.dataSchema ?? [], fields, out)
  return out
}

const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)

/** Problems the owner can fix before sending: required and empty, not a number, out of range. */
export function validate(fields: FlowField[], values: FlowValues): Record<string, string> {
  const problems: Record<string, string> = {}
  for (const f of fields) {
    const v = values[f.name]
    if (f.kind === 'section') {
      const inner = validate(f.fields, (v && typeof v === 'object' ? v : {}) as FlowValues)
      for (const [k, m] of Object.entries(inner)) problems[`${f.name}.${k}`] = m
      continue
    }
    if (f.kind === 'constant' || f.kind === 'boolean') continue
    if (empty(v)) {
      if (f.required) problems[f.name] = `${f.label} is needed`
      continue
    }
    if (f.kind === 'number') {
      const n = typeof v === 'number' ? v : Number(String(v).trim())
      if (!Number.isFinite(n)) problems[f.name] = `${f.label} must be a number`
      else if (f.integer && !Number.isInteger(n)) problems[f.name] = `${f.label} must be a whole number`
      else if (f.min !== null && n < f.min) problems[f.name] = `${f.label} must be at least ${f.min}`
      else if (f.max !== null && n > f.max) problems[f.name] = `${f.label} must be at most ${f.max}`
    }
    if (f.kind === 'location') {
      const loc = v as { latitude?: unknown; longitude?: unknown }
      const lat = Number(loc?.latitude)
      const lon = Number(loc?.longitude)
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) problems[f.name] = `${f.label} needs a latitude (−90 to 90) and longitude (−180 to 180)`
    }
    if (f.kind === 'duration') {
      const d = v as Record<string, unknown>
      if (['days', 'hours', 'minutes', 'seconds'].some((k) => d?.[k] !== undefined && d?.[k] !== '' && !Number.isFinite(Number(d[k])))) problems[f.name] = `${f.label} must be numbers`
    }
  }
  return problems
}

/** The values as HA reads them: numbers as numbers, empty optional fields left out, sections nested. */
export function toInput(fields: FlowField[], values: FlowValues): FlowValues {
  const out: FlowValues = {}
  for (const f of fields) {
    const v = values[f.name]
    if (f.kind === 'section') {
      const inner = toInput(f.fields, (v && typeof v === 'object' ? v : {}) as FlowValues)
      if (Object.keys(inner).length || f.required) out[f.name] = inner
      continue
    }
    if (f.kind === 'constant') { out[f.name] = f.value; continue }
    if (f.kind === 'boolean') { out[f.name] = v === true; continue }
    if (empty(v)) continue
    if (f.kind === 'number') { out[f.name] = typeof v === 'number' ? v : Number(String(v).trim()); continue }
    // A free-form list (custom values, nothing to pick from) is typed one per line or comma.
    if (f.kind === 'select' && f.multiple && typeof v === 'string') {
      const list = v.split(/[\n,]/).map((x) => x.trim()).filter(Boolean)
      if (list.length) out[f.name] = list
      continue
    }
    if (f.kind === 'location') {
      const loc = v as { latitude?: unknown; longitude?: unknown; radius?: unknown }
      out[f.name] = { latitude: Number(loc.latitude), longitude: Number(loc.longitude), ...(f.radius && loc.radius !== undefined && loc.radius !== '' ? { radius: Number(loc.radius) } : {}) }
      continue
    }
    if (f.kind === 'duration') {
      const d = v as Record<string, unknown>
      const parts: Record<string, number> = {}
      for (const k of ['days', 'hours', 'minutes', 'seconds']) if (d?.[k] !== undefined && d[k] !== '') parts[k] = Number(d[k])
      if (Object.keys(parts).length) out[f.name] = parts
      continue
    }
    // Text is trimmed, a password never (its spaces may be part of it).
    out[f.name] = (f.kind === 'text' || f.kind === 'unknown') && typeof v === 'string' && !(f.kind === 'text' && f.secret) ? v.trim() : v
  }
  return out
}

/** The choices an entity, area or device field offers, from the registry the admin screens read. */
export function optionsFor(field: FlowField, registry: AdminRegistry | null): Option[] {
  if (!registry) return []
  const byName = (a: Option, b: Option) => a.label.localeCompare(b.label)
  if (field.kind === 'area') return registry.areas.map((a) => ({ value: a.id, label: a.name })).sort(byName)
  if (field.kind === 'device') {
    return registry.devices
      .filter((d) => (!field.integration || d.integration === field.integration) && (!field.manufacturer || d.manufacturer === field.manufacturer) && (!field.model || d.model === field.model))
      .map((d) => ({ value: d.id, label: d.name })).sort(byName)
  }
  if (field.kind === 'entity') {
    const deviceIntegration = new Map(registry.devices.map((d) => [d.id, d.integration]))
    return registry.entities
      .filter((e) => !e.disabled && (!field.domains.length || field.domains.includes(e.domain)) && (!field.integration || deviceIntegration.get(e.deviceId ?? '') === field.integration))
      .map((e) => ({ value: e.id, label: e.name })).sort(byName)
  }
  return []
}

/** Whether any field needs the registry for its choices (the clients load it only then). */
export function needsRegistry(fields: FlowField[]): boolean {
  return fields.some((f) => f.kind === 'entity' || f.kind === 'area' || f.kind === 'device' || (f.kind === 'section' && needsRegistry(f.fields)))
}

/** Search the integrations to add: every word must appear in the name or the domain. */
export function searchIntegrations<T extends { domain: string; name: string }>(list: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return list
  return list.filter((i) => {
    const hay = `${i.name} ${i.domain.replace(/_/g, ' ')}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** Seconds left of a permit-join window, never below 0. */
export function secondsLeft(until: string | null, now: number): number {
  if (!until) return 0
  const t = Date.parse(until)
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - now) / 1000)) : 0
}

/** "512 KB", "1.4 GB". */
export function sizeWords(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
  return `${i === 0 || v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/**
 * Values to keep when HA answers with the same form again (a field error): what the owner
 * typed, for every field still there; HA's suggestions for the rest.
 */
export function carryValues(prev: FlowStep | null, next: FlowStep, values: FlowValues, fields: FlowField[] = fieldsOf(next, {})): FlowValues {
  const fresh = initialValues(next, fields)
  if (!prev || prev.flowId !== next.flowId || prev.stepId !== next.stepId || next.type !== 'form') return fresh
  const out: FlowValues = { ...fresh }
  for (const f of fields) if (f.name in values) out[f.name] = values[f.name]
  return out
}

/**
 * The field a refused step names: HA answers malformed input with a 400 whose message ends
 * `@ data['baudrate']`. Null when it names none of this step's fields.
 */
export function errorField(message: string, fields: FlowField[]): string | null {
  const m = /@ data\['([^'\]]{1,120})'\]/.exec(String(message))
  if (!m) return null
  const names = new Set<string>()
  const walk = (list: FlowField[], prefix: string) => {
    for (const f of list) {
      names.add(`${prefix}${f.name}`)
      if (f.kind === 'section') walk(f.fields, `${prefix}${f.name}.`)
    }
  }
  walk(fields, '')
  return names.has(m[1]) ? m[1] : null
}

/**
 * Whether the backup started after `before` (the last one then) has finished: HA is idle
 * again and its newest backup is another one. Never the count, which retention can keep level.
 */
export function backupDone(before: BackupSummary | null, next: SystemStatus): boolean {
  const b = next.backup
  if (b.error || (b.state && b.state !== 'idle') || !b.last) return false
  return !before || b.last.id !== before.id || b.last.at !== before.at
}

/** HA is making a backup now (its manager's state), so another can't start. */
export const backingUp = (s: SystemStatus | null) => Boolean(s && s.backup.state && s.backup.state !== 'idle')

/**
 * What is in an area as HA counts it (so Delete is offered exactly when the bridge allows it),
 * and the words for its row: things no screen here shows are named as hidden.
 */
export function areaUse(area: AdminArea, registry: AdminRegistry): { used: number; words: string } {
  const shown = registry.devices.filter((d) => d.areaId === area.id).length + registry.entities.filter((e) => e.areaId === area.id).length
  const used = typeof area.count === 'number' ? area.count : shown
  const hidden = typeof area.hidden === 'number' ? area.hidden : Math.max(0, used - shown)
  if (!used) return { used, words: 'Empty' }
  const seen = used - hidden
  return { used, words: [seen ? `${seen} in it` : null, hidden ? `${hidden} hidden item${hidden === 1 ? '' : 's'} (Home Assistant's own)` : null].filter(Boolean).join(' · ') }
}

/**
 * HA 2026.11's refusal of a step (`details.errors` on the bridge's 400): `{ <field>: ["expected int"] }`
 * or `{ base: ["invalid latitude at 'location.latitude'"] }`. Each lands on the field it names
 * (a path's deepest field this step has); the rest is one line for the whole form.
 */
export function flowErrors(errors: Record<string, string[] | string> | null | undefined, fields: FlowField[]): { fields: Record<string, string>; base: string | null } {
  const names = new Set<string>()
  const walk = (list: FlowField[], prefix: string) => {
    for (const f of list) {
      names.add(`${prefix}${f.name}`)
      if (f.kind === 'section') walk(f.fields, `${prefix}${f.name}.`)
    }
  }
  walk(fields, '')
  const fieldFor = (path: string) => {
    const parts = path.split('.')
    for (let n = parts.length; n > 0; n -= 1) {
      const name = parts.slice(0, n).join('.')
      if (names.has(name)) return name
    }
    return null
  }
  const out: Record<string, string> = {}
  const rest: string[] = []
  for (const [key, value] of Object.entries(errors ?? {})) {
    for (const raw of ([] as unknown[]).concat(value).filter((x): x is string => typeof x === 'string')) {
      const at = /^(.*?)\s+at '([^']{1,200})'$/.exec(raw)
      const field = key === 'base' ? (at ? fieldFor(at[2]) : null) : fieldFor(key)
      const words = ownerWords(key === 'base' && at && field ? at[1] : raw)
      if (field) out[field] = out[field] ? `${out[field]}; ${words}` : words
      else rest.push(raw)
    }
  }
  return { fields: out, base: rest.length ? `Home Assistant didn't accept that: ${rest.join('; ')}` : null }
}

/**
 * Where a backup started after `before` stands: done (HA idle with a newer backup), failed
 * (HA idle again with none, after it was seen busy, or its last job now says failed when it
 * did not before), or running.
 */
export function backupOutcome(before: SystemStatus['backup'] | null, next: SystemStatus, sawBusy: boolean): 'done' | 'failed' | 'running' {
  if (backupDone(before?.last ?? null, next)) return 'done'
  const b = next.backup
  if (b.error || (b.state && b.state !== 'idle')) return 'running'
  const newlyFailed = b.lastEvent?.state === 'failed' && before?.lastEvent?.state !== 'failed'
  return sawBusy || newlyFailed ? 'failed' : 'running'
}

// Voluptuous's words for the commonest refusals, as the owner would say them.
const OWNER_WORDS: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^expected int$/i, () => 'Enter a whole number'],
  [/^expected float$/i, () => 'Enter a number'],
  [/^expected (?:str|a string)$/i, () => 'Enter some text'],
  [/^expected bool(?:ean)?$/i, () => 'Choose yes or no'],
  [/^required key not provided$/i, () => 'This is needed'],
  [/^(?:value must be one of .*|not a valid value)$/i, () => 'Choose one of the options'],
  [/^expected a URL$/i, () => 'Enter a full web address, starting with http:// or https://'],
  [/^value must be at most (-?[\d.]+)$/i, (m) => `Enter ${m[1]} or less`],
  [/^value must be at least (-?[\d.]+)$/i, (m) => `Enter ${m[1]} or more`],
  [/^length of value must be at most (\d+)$/i, (m) => `Use ${m[1]} characters or fewer`],
  [/^length of value must be at least (\d+)$/i, (m) => `Use at least ${m[1]} characters`],
]

/** HA's refusal of a field in the owner's words; anything not known stays as HA wrote it. */
export function ownerWords(message: string): string {
  const text = String(message).trim()
  for (const [pattern, say] of OWNER_WORDS) {
    const m = pattern.exec(text)
    if (m) return say(m)
  }
  return text
}
