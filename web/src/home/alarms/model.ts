// The alarm editor's pure logic, one copy for the web and the app: the spec checked
// as the bridge checks it (home/alarms/spec.ts, same rules and the same messages,
// so the editor refuses before a save what the bridge would refuse), when an alarm
// rings (day keys stepped in Home Assistant's zone, never an instant plus 24 hours,
// so a DST night neither skips nor doubles a ring), and the words the screens use.
// No React, no fetch, no imports but the types. Copied byte for byte to
// mobile/src/lib/home/alarms/model.ts; alarms.shared.test.mjs checks the copy and
// runs it against spec.ts.
import type { AlarmRingState, AlarmSpec, AlarmView, SoundKind, Weekday } from './types'

export const WEEKDAYS: readonly Weekday[] = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as Weekday[])
export const SOUNDS: readonly SoundKind[] = Object.freeze(['tone', 'spotify', 'brown'] as SoundKind[])
export const MAX_ALARMS = 30
/** The ring script gives up after an hour of ringing (home/alarms/compile.ts). */
export const RING_MAX_MS = 60 * 60_000

/** A spec the bridge would refuse; `message` is the bridge's own. */
export class AlarmSpecError extends Error {}
const bad = (message: string): never => { throw new AlarmSpecError(message) }
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

const ID = /^[a-z0-9][a-z0-9_]{0,39}$/
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const LABEL = /^[\p{L}\p{N} .,:;!?'’()&+\-/]{0,60}$/u
const PLAYLIST = /^[\p{L}\p{N} .,:;!?'’()&+\-/_=@]{1,200}$/u
// A playlist named for brown noise is a streamed track; brown noise is the `brown` sound, the local loop.
const BROWN_NOISE_NAME = /(?<![\p{L}\p{N}])brown(?:ian)?(?:[\s\p{Pd}_+.]|%20){0,10}noises?(?![\p{L}\p{N}])/iu
const entityOf = (domain: string) => new RegExp(`^${domain}\\.[a-z0-9_]{1,120}$`)
const LIGHT = entityOf('light')
const WEATHER = entityOf('weather')
const CALENDAR = entityOf('calendar')
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/

const KEYS = new Set(['id', 'label', 'enabled', 'time', 'days', 'date', 'sound', 'volume', 'escalate', 'sunrise', 'snooze', 'dismiss', 'skipAway', 'phoneAlert', 'skipNext'])

type Loose = Record<string, unknown>

const num = (v: unknown, what: string, min: number, max: number, fallback: number): number => {
  if (v === undefined || v === null) return fallback
  const n = Number(v)
  if (!Number.isFinite(n) || n < min || n > max) bad(`${what} must be a number from ${min} to ${max}`)
  return n
}
const obj = (v: unknown, what: string): Loose => {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) bad(`${what} must be an object`)
  return v as Loose
}
const only = (o: Loose, keys: string[], what: string) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${what} has no field ${JSON.stringify(k).slice(0, 40)}`)
}
const ids = (v: unknown, re: RegExp, what: string, max = 10): string[] => {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > max) bad(`${what} must be a list of at most ${max} entity ids`)
  for (const id of v as unknown[]) if (typeof id !== 'string' || !re.test(id)) bad(`${what}: ${JSON.stringify(id).slice(0, 80)} is not a ${re.source.split('\\')[0].slice(1)} entity id`)
  return [...new Set(v as string[])]
}

/** Whether the bridge takes `value` as a playlist (a Music Assistant URI or name). */
export const playlistOk = (value: string) => PLAYLIST.test(value.trim())

/**
 * What to search Music Assistant for as the owner types in the playlist field: the
 * words, not a URI (a URI is taken as it is), at least two characters, at most 100.
 */
export function playlistQuery(typed: string): string | null {
  const q = typed.trim()
  if (q.length < 2 || q.length > 100 || looksLikeUri(q)) return null
  return q
}

/** A Music Assistant URI (`spotify://…`, `library://…`, `spotify--x://…`), a Spotify URI or a web link: taken as it is, never searched. */
export const looksLikeUri = (q: string) =>
  /^[a-z][a-z0-9_]*(?:--[a-z0-9]+)?:\/\//i.test(q) || /^spotify:(?:playlist|album|track|artist|user|show|episode):/i.test(q)

/** The top-level fields of `draft` that differ from `initial`: an edit sends only these, so a skip set meanwhile (by voice) is kept. */
export function changedFields(initial: AlarmSpec, draft: AlarmSpec): Partial<AlarmSpec> {
  const out: Loose = {}
  for (const k of KEYS) {
    if (k === 'id') continue
    const before = (initial as unknown as Loose)[k]
    const after = (draft as unknown as Loose)[k]
    if (JSON.stringify(before) !== JSON.stringify(after)) out[k] = after
  }
  // Days and a date go together: a switch between them names both.
  if ('days' in out || 'date' in out) { out.days = draft.days; out.date = draft.date }
  return out as Partial<AlarmSpec>
}

export type ProblemPlace = 'time' | 'repeat' | 'label' | 'sound' | 'volume' | 'escalate' | 'sunrise' | 'snooze' | 'dismiss' | 'save'

/**
 * The bridge's refusal in the owner's words, and the part of the form it belongs to,
 * so the editor shows it there. Anything not recognised keeps the bridge's words, by Save.
 */
const LABEL_CHAR = /^[\p{L}\p{N} .,:;!?'’()&+\-/]$/u
const PLAYLIST_CHAR = /^[\p{L}\p{N} .,:;!?'’()&+\-/_=@]$/u
const LABEL_TAKES = "letters, numbers, spaces and . , : ; ! ? ' ’ ( ) & + - /"

/** The characters in `value` the bridge refuses (by its own allow list), each once, in order. */
export function refusedChars(value: string, allowed: RegExp): string[] {
  const out: string[] = []
  for (const ch of Array.from(value)) if (!allowed.test(ch) && !out.includes(ch)) out.push(ch)
  return out
}
const quoteChars = (chars: string[]) => chars.map((c) => (c === ' ' ? 'the space' : c)).join(' ')

export function problemWords(message: string, draft?: Pick<AlarmSpec, 'sound' | 'dismiss'> & { label?: string }): { place: ProblemPlace; text: string } {
  const m = message
  if (m.startsWith('time must')) return { place: 'time', text: 'Pick a time.' }
  if (m.startsWith('days must') || m.startsWith('give either days')) return { place: 'repeat', text: 'Pick at least one day, or Once.' }
  if (m.startsWith('days:')) return { place: 'repeat', text: 'Pick the days from the week.' }
  if (m.startsWith('date must')) return { place: 'repeat', text: 'Pick a date.' }
  if (/has already passed$/.test(m)) return { place: 'repeat', text: 'That time has already passed. Pick a later time or another day.' }
  if (m.startsWith('label must')) {
    // Name what was typed that a label cannot hold, from the bridge's own allow list.
    const bad = refusedChars(draft?.label?.trim() ?? '', LABEL_CHAR)
    return { place: 'label', text: bad.length ? `Remove ${quoteChars(bad)}: a label takes ${LABEL_TAKES}.` : `A label is at most 60 characters of ${LABEL_TAKES}.` }
  }
  if (m.startsWith('sound.playlist names brown noise')) return { place: 'sound', text: 'Brown noise is its own sound: pick Brown noise rather than a playlist.' }
  if (m.startsWith('dismiss.playlist names brown noise')) return { place: 'dismiss', text: 'Brown noise isn\'t a playlist: leave this empty, or pick music.' }
  if (m.startsWith('sound.playlist')) {
    const typed = draft?.sound.playlist?.trim() ?? ''
    const bad = refusedChars(typed, PLAYLIST_CHAR)
    return { place: 'sound', text: !typed ? 'Pick a playlist, or paste its Spotify URI.' : bad.length ? `Remove ${quoteChars(bad)}, or pick it from the search, or paste its Spotify URI.` : 'Pick it from the search, or paste its Spotify URI.' }
  }
  if (m.startsWith('sound.')) return { place: 'sound', text: 'Pick a sound.' }
  if (m.startsWith('volume.start must not be above')) return { place: 'volume', text: 'The start can\'t be louder than the maximum.' }
  if (m.startsWith('volume.')) return { place: 'volume', text: 'Pick a volume within the sliders\' range.' }
  if (m.startsWith('sunrise.lights must name')) return { place: 'sunrise', text: 'Pick at least one light for the sunrise, or turn it off.' }
  if (m.startsWith('sunrise.')) return { place: 'sunrise', text: 'Pick the sunrise\'s length and lights again.' }
  if (m.startsWith('escalate.')) return { place: 'escalate', text: 'Pick when it gets louder (0 to 45 minutes) and up to 10 lights.' }
  if (m.startsWith('snooze.')) return { place: 'snooze', text: 'Snooze is 1 to 30 minutes, at most 10 times.' }
  if (m.startsWith('dismiss.playlist')) {
    const bad = refusedChars(draft?.dismiss.playlist?.trim() ?? '', PLAYLIST_CHAR)
    return { place: 'dismiss', text: bad.length ? `Remove ${quoteChars(bad)}, or pick it from the search, or paste its Spotify URI.` : 'Pick it from the search, or paste its Spotify URI.' }
  }
  if (m.startsWith('dismiss.')) return { place: 'dismiss', text: 'Pick up to 10 lights, one weather and up to 5 calendars.' }
  if (/^at most \d+ alarms/.test(m)) return { place: 'save', text: `Totem keeps at most ${MAX_ALARMS} alarms. Delete one to add another.` }
  return { place: 'save', text: m }
}

/** A new alarm's id from its time and a few random letters: `wake_0630_k3f9` (spec.ts newAlarmId). */
export function newAlarmId(time: string, rand = Math.random): string {
  const tail = Array.from({ length: 4 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(rand() * 31)]).join('')
  return `wake_${String(time || '').replace(':', '')}_${tail}`.replace(/[^a-z0-9_]/g, '')
}

/**
 * Checks and fills in a spec exactly as spec.ts `normalizeAlarm` does: throws
 * AlarmSpecError with the bridge's message. `tz` is Home Assistant's zone.
 */
export function normalizeAlarm(input: unknown, { previous = null, now = new Date(), tz }: { previous?: AlarmSpec | null; now?: Date; tz?: string | null } = {}): AlarmSpec {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('an alarm must be an object')
  const given = input as Loose
  for (const k of Object.keys(given)) if (!KEYS.has(k)) bad(`an alarm has no field ${JSON.stringify(k).slice(0, 40)}`)
  const src: Loose = { ...(previous || {}), ...given }

  const time = String(src.time ?? '')
  if (!TIME.test(time)) bad('time must be HH:MM, 24-hour, like 06:30')
  const id = src.id ?? newAlarmId(time)
  if (typeof id !== 'string' || !ID.test(id)) bad('id must be 1–40 lower-case letters, digits or _')
  if ((id as string).endsWith('_sunrise')) bad('id must not end in _sunrise')

  const label = String(src.label ?? '').trim()
  if (!LABEL.test(label)) bad('label must be at most 60 letters, digits, spaces and ordinary punctuation (no braces, %, # or \\)')

  let days = (has(given, 'date') && !has(given, 'days') ? null : src.days ?? null) as unknown
  const date = (has(given, 'days') && !has(given, 'date') ? null : src.date ?? null) as unknown
  if (days !== null) {
    if (!Array.isArray(days) || !days.length) bad('days must be a non-empty list like ["mon","tue"]')
    for (const d of days as unknown[]) if (!WEEKDAYS.includes(d as Weekday)) bad(`days: ${JSON.stringify(d).slice(0, 20)} is not one of ${WEEKDAYS.join(', ')}`)
    const list = days as Weekday[]
    days = WEEKDAYS.filter((d) => list.includes(d))
  }
  if (date !== null && !isDayKey(date)) bad('date must be a day, YYYY-MM-DD')
  if ((days === null) === (date === null)) bad('give either days (repeating) or date (once), not both')

  const s = obj(src.sound, 'sound')
  only(s, ['kind', 'playlist'], 'sound')
  const kind = (s.kind ?? 'tone') as SoundKind
  if (!SOUNDS.includes(kind)) bad(`sound.kind must be one of ${SOUNDS.join(', ')}`)
  let playlist: string | null = null
  if (kind === 'spotify') {
    playlist = String(s.playlist ?? '').trim()
    if (!PLAYLIST.test(playlist)) bad('sound.playlist must be a Music Assistant URI or name (letters, digits and : / . _ - only)')
    if (BROWN_NOISE_NAME.test(playlist)) bad('sound.playlist names brown noise: use sound kind "brown", the local loop, not a music service')
  } else if (s.playlist != null) bad('sound.playlist is only for a spotify sound')

  const v = obj(src.volume, 'volume')
  only(v, ['start', 'max', 'rampMinutes'], 'volume')
  const volume = {
    start: num(v.start, 'volume.start', 0.01, 1, 0.1),
    max: num(v.max, 'volume.max', 0.05, 1, 0.7),
    rampMinutes: num(v.rampMinutes, 'volume.rampMinutes', 0, 30, 3),
  }
  if (volume.start > volume.max) bad('volume.start must not be above volume.max')

  const e = obj(src.escalate, 'escalate')
  only(e, ['afterMinutes', 'lights'], 'escalate')
  const escalate = { afterMinutes: Math.round(num(e.afterMinutes, 'escalate.afterMinutes', 0, 45, 10)), lights: ids(e.lights, LIGHT, 'escalate.lights') }

  let sunrise: AlarmSpec['sunrise'] = null
  if (src.sunrise != null) {
    const r = obj(src.sunrise, 'sunrise')
    only(r, ['minutes', 'lights'], 'sunrise')
    sunrise = { minutes: Math.round(num(r.minutes, 'sunrise.minutes', 1, 60, 20)), lights: ids(r.lights, LIGHT, 'sunrise.lights') }
    if (!sunrise.lights.length) bad('sunrise.lights must name at least one light')
  }

  const z = obj(src.snooze, 'snooze')
  only(z, ['minutes', 'max'], 'snooze')
  const snooze = { minutes: Math.round(num(z.minutes, 'snooze.minutes', 1, 30, 9)), max: Math.round(num(z.max, 'snooze.max', 0, 10, 3)) }

  const d = obj(src.dismiss, 'dismiss')
  only(d, ['lights', 'weather', 'calendars', 'playlist'], 'dismiss')
  const dismiss: AlarmSpec['dismiss'] = {
    lights: ids(d.lights, LIGHT, 'dismiss.lights'),
    weather: d.weather == null || d.weather === '' ? null : ids([d.weather], WEATHER, 'dismiss.weather')[0],
    calendars: ids(d.calendars, CALENDAR, 'dismiss.calendars', 5),
    playlist: null,
  }
  if (d.playlist != null && d.playlist !== '') {
    dismiss.playlist = String(d.playlist).trim()
    if (!PLAYLIST.test(dismiss.playlist)) bad('dismiss.playlist must be a Music Assistant URI or name')
    if (BROWN_NOISE_NAME.test(dismiss.playlist)) bad('dismiss.playlist names brown noise, which plays from the local loop, not a music service')
  }

  let skipNext = (src.skipNext ?? null) as string | null
  if (skipNext !== null && !isDayKey(skipNext)) bad('skipNext must be a day, YYYY-MM-DD, or null')
  if (skipNext && tz && skipNext < todayKey(now, tz)) skipNext = null

  const bool = (value: unknown, what: string, fallback: boolean): boolean => {
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'boolean') bad(`${what} must be true or false`)
    return value as boolean
  }

  const enabled = bool(src.enabled, 'enabled', true)
  if (enabled && date && tz && instantOn(date as string, time, tz) <= now.getTime()) bad(`${date} ${time} has already passed`)

  return {
    id: id as string,
    label,
    enabled,
    time,
    days: days as Weekday[] | null,
    date: date as string | null,
    sound: { kind, playlist },
    volume,
    escalate,
    sunrise,
    snooze,
    dismiss,
    skipAway: bool(src.skipAway, 'skipAway', true),
    phoneAlert: bool(src.phoneAlert, 'phoneAlert', false),
    skipNext,
  }
}

/** The bridge's message for a spec it would refuse, or null when it would take it. */
export function alarmProblem(input: unknown, opts: Parameters<typeof normalizeAlarm>[1] = {}): string | null {
  try { normalizeAlarm(input, opts); return null } catch (e) {
    if (e instanceof AlarmSpecError) return e.message
    throw e
  }
}

/** "Weekdays 06:30", "Once on 2026-12-01 07:00" (spec.ts describeAlarm). */
export function describeAlarm(a: Pick<AlarmSpec, 'label' | 'date' | 'days' | 'time'>): string {
  const days = a.days ?? []
  const when = a.date ? `Once on ${a.date}` : days.length === 7 ? 'Every day'
    : days.join(',') === 'mon,tue,wed,thu,fri' ? 'Weekdays'
      : days.join(',') === 'sun,sat' ? 'Weekends' : days.map((d) => d[0].toUpperCase() + d.slice(1)).join(' ')
  return `${a.label ? `${a.label}: ` : ''}${when} ${a.time}`
}

// ---- the editor's draft -------------------------------------------------------------

export const WEEKDAY_SET: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri']

/** A new alarm as the quick add starts it: weekdays at `time`, every other option at the bridge's default. */
export function blankAlarm(time = '07:00'): AlarmSpec {
  return normalizeAlarm({ id: 'new', time, days: [...WEEKDAY_SET] })
}

/**
 * What a save sends: the whole spec, so the bridge stores exactly what the editor
 * shows. A new alarm leaves its id to the bridge.
 */
export function alarmPayload(draft: AlarmSpec, { isNew }: { isNew: boolean }): Partial<AlarmSpec> {
  const { id, ...rest } = draft
  return isNew ? rest : { id, ...rest }
}

/** The spec inside a listed alarm (its summary, next ring and ring state left out). */
export function specOf(a: AlarmSpec): AlarmSpec {
  const out: Loose = {}
  for (const k of KEYS) if (has(a, k)) out[k] = (a as unknown as Loose)[k]
  return out as unknown as AlarmSpec
}

/** Whether `a` and `b` are the same alarm as far as the bridge is concerned. */
export function sameAlarm(a: AlarmSpec, b: AlarmSpec): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Toggle a weekday, keeping Sunday-first order. */
export function toggleDay(days: Weekday[] | null, day: Weekday): Weekday[] {
  const set = new Set(days ?? [])
  if (set.has(day)) set.delete(day)
  else set.add(day)
  return WEEKDAYS.filter((d) => set.has(d))
}

// ---- days and instants --------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0')
const formatters = new Map<string, Intl.DateTimeFormat>()
function formatterFor(tz: string) {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    })
    formatters.set(tz, f)
  }
  return f
}
function partsIn(ts: number, tz: string) {
  const out: Record<string, number> = {}
  for (const p of formatterFor(tz).formatToParts(new Date(ts))) if (p.type !== 'literal') out[p.type] = Number(p.value)
  return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute, second: out.second }
}
const wallClockAsUtc = (ts: number, tz: string) => {
  const p = partsIn(ts, tz)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
}
const offsetMs = (ts: number, tz: string) => wallClockAsUtc(ts, tz) - ts

/** A wall-clock time in `tz` as an instant; a time a spring-forward night skips moves past the gap, a repeated one is its first (jobs/schedule.ts zonedToUtc). */
export function zonedToUtc({ year, month, day, hour, minute }: { year: number; month: number; day: number; hour: number; minute: number }, tz: string): number {
  const naive = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
  const coarse = offsetMs(naive, tz)
  const refined = offsetMs(naive - coarse, tz)
  const ts = naive - refined
  if (wallClockAsUtc(ts, tz) === naive) return ts
  return naive - coarse
}

export function isDayKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = DAY_KEY.exec(value)
  if (!m) return false
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` === value
}

/** The day `now` is in `tz`, as YYYY-MM-DD. */
export function todayKey(now: Date | number, tz: string): string {
  const p = partsIn(typeof now === 'number' ? now : now.getTime(), tz)
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`
}

export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split('-').map(Number)
  const at = new Date(Date.UTC(y, m - 1, d + n))
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(key: string): number {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/** The instant `hhmm` happens on `dayKey` in `tz` (spec.ts instantOn). */
export function instantOn(dayKey: string, hhmm: string, tz: string): number {
  const [year, month, day] = dayKey.split('-').map(Number)
  const [hour, minute] = hhmm.split(':').map(Number)
  return zonedToUtc({ year, month, day, hour, minute }, tz)
}

// ---- when it rings (spec.ts, the same stepping) --------------------------------------

/** The away days Home Assistant's alarms skip; null while the bridge has not said (awayDaysOf). */
export type AwayDays = string[] | null

/** The away days in the bridge's answer: the next 14 as day keys, `value` ('' for none). */
export const awayDaysOf = (data: { away: { value?: string } | null } | null | undefined): AwayDays =>
  (typeof data?.away?.value === 'string' ? data.away.value.split(',').filter(isDayKey) : null)

type Ringable = Pick<AlarmSpec, 'id' | 'enabled' | 'time' | 'days' | 'date' | 'skipNext' | 'skipAway'>
export type Ring = { alarmId: string; dayKey: string; at: number }

export function setFor(alarm: Pick<AlarmSpec, 'days' | 'date'>, dayKey: string): boolean {
  return alarm.date ? alarm.date === dayKey : (alarm.days ?? []).includes(WEEKDAYS[weekdayOf(dayKey)])
}

export function ringsOn(alarm: Ringable, dayKey: string, { awayDays = [] as string[] } = {}): boolean {
  if (!alarm.enabled || !setFor(alarm, dayKey)) return false
  if (alarm.skipNext === dayKey) return false
  if (alarm.skipAway && awayDays.includes(dayKey)) return false
  return true
}

export function ringsBetween(alarm: Ringable, from: number, to: number, tz: string, { awayDays = [] as string[] } = {}): Ring[] {
  const out: Ring[] = []
  let key = addDays(todayKey(from, tz), -1)
  const last = addDays(todayKey(to, tz), 1)
  for (; key <= last; key = addDays(key, 1)) {
    if (!ringsOn(alarm, key, { awayDays })) continue
    const at = instantOn(key, alarm.time, tz)
    if (at >= from && at <= to) out.push({ alarmId: alarm.id, dayKey: key, at })
  }
  return out
}

/** The next ring of any alarm strictly after `from` within `horizonDays`, or null. */
export function nextRing(alarms: Ringable[], from: number, tz: string, { awayDays = [] as string[], horizonDays = 8 } = {}): Ring | null {
  let best: Ring | null = null
  for (const alarm of alarms) {
    const next = ringsBetween(alarm, from + 1, from + horizonDays * 86_400_000, tz, { awayDays })[0]
    if (next && (!best || next.at < best.at)) best = next
  }
  return best
}

/** The ring a skip would skip: the next one with any skip set aside. */
export function skippableRing(alarm: Ringable, from: number, tz: string, { awayDays = [] as AwayDays } = {}): Ring | null {
  return nextRing([{ ...alarm, skipNext: null }], from, tz, { awayDays: awayDays ?? [] })
}

/** The latest ring at or before `at` within the last two days, skips and away days counted as HA counts them. */
export function lastRing(alarm: Ringable, at: number, tz: string, { awayDays = [] as string[] } = {}): Ring | null {
  const rings = ringsBetween(alarm, at - 2 * 86_400_000, at, tz, { awayDays })
  return rings[rings.length - 1] ?? null
}

// ---- words --------------------------------------------------------------------------

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "6:30 AM" for "06:30"; `clock24` keeps "06:30". */
export function timeWords(hhmm: string, clock24 = false): string {
  const [h, m] = hhmm.split(':').map(Number)
  if (clock24) return `${pad(h)}:${pad(m)}`
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`
}

/** An instant's wall-clock time in `tz` as HH:MM. */
export function clockIn(at: number, tz: string): string {
  const p = partsIn(at, tz)
  return `${pad(p.hour)}:${pad(p.minute)}`
}

/** "today", "tomorrow", "Saturday" (within the week), "Tue 1 Dec": `dayKey` seen from `today`. */
export function dayWords(dayKey: string, today: string): string {
  if (dayKey === today) return 'today'
  if (dayKey === addDays(today, 1)) return 'tomorrow'
  if (dayKey === addDays(today, -1)) return 'yesterday'
  if (dayKey > today && dayKey < addDays(today, 7)) return DAY_NAMES[weekdayOf(dayKey)]
  const [, m, d] = dayKey.split('-').map(Number)
  return `${DAY_SHORT[weekdayOf(dayKey)]} ${d} ${MONTHS[m - 1]}`
}

/** "in 7 h 30 min", "in 20 min", "in under a minute", "in 3 days": instants, so a DST night counts its real hours. */
export function inWords(at: number, now: number): string {
  const min = Math.round((at - now) / 60_000)
  if (min < 1) return 'in under a minute'
  if (min < 60) return `in ${min} min`
  const h = Math.floor(min / 60)
  const rest = min % 60
  if (h < 24) return rest ? `in ${h} h ${rest} min` : `in ${h} h`
  const days = Math.floor(min / 1440)
  return `in ${days} day${days === 1 ? '' : 's'}`
}

/** "Tomorrow at 6:30 AM": a ring instant in `tz`, from `now`. Its clock is HA's (a skipped time reads as when it rings). */
export function ringWords(at: number, now: number, tz: string, clock24 = false): string {
  const words = dayWords(todayKey(at, tz), todayKey(now, tz))
  return `${words[0].toUpperCase()}${words.slice(1)} at ${timeWords(clockIn(at, tz), clock24)}`
}

/** A `when` inside a sentence: "then tomorrow at 6:30 AM", "Rings Monday at 6:30 AM". */
export const inSentence = (when: string) => when.replace(/^(Today|Tomorrow|Yesterday)\b/, (m) => m.toLowerCase())

/** "Weekdays", "Every day", "Weekends", "Mon, Wed, Fri", "Once, Tue 1 Dec". */
export function repeatWords(a: Pick<AlarmSpec, 'days' | 'date'>, today?: string): string {
  if (a.date) {
    const [, m, d] = a.date.split('-').map(Number)
    const w = today ? dayWords(a.date, today) : ''
    return `Once, ${w && !/\d/.test(w) ? w : `${DAY_SHORT[weekdayOf(a.date)]} ${d} ${MONTHS[m - 1]}`}`
  }
  const days = a.days ?? []
  if (days.length === 7) return 'Every day'
  if (days.join(',') === 'mon,tue,wed,thu,fri') return 'Weekdays'
  if (days.join(',') === 'sun,sat') return 'Weekends'
  // Monday first, as people say a week.
  const order = [...days].sort((x, y) => ((WEEKDAYS.indexOf(x) + 6) % 7) - ((WEEKDAYS.indexOf(y) + 6) % 7))
  return order.map((d) => DAY_SHORT[WEEKDAYS.indexOf(d)]).join(', ')
}

export type NextWords = {
  /** "Tomorrow at 6:30 AM", or "Off", or "Not ringing this week". */
  when: string
  /** "in 8 h 15 min", or null when nothing is coming. */
  until: string | null
  /** "Skipping tomorrow" while a skip is set, else null. */
  skipped: string | null
}

/**
 * The list row's words for an alarm: the next ring (the bridge's `nextAt` when given,
 * else worked out here), how long until it, and the skip if one is set.
 */
export function nextWords(alarm: Ringable & { nextAt?: string | null }, now: number, tz: string, { awayDays = [] as AwayDays, clock24 = false } = {}): NextWords {
  const today = todayKey(now, tz)
  const skipped = alarm.enabled && alarm.skipNext && alarm.skipNext >= today ? `Skipping ${dayWords(alarm.skipNext, today)}` : null
  if (!alarm.enabled) return { when: 'Off', until: null, skipped: null }
  const given = alarm.nextAt ? Date.parse(alarm.nextAt) : NaN
  // A nextAt already passed (the list was read before that ring) is worked out again.
  const at = Number.isFinite(given) && given > now ? given : nextRing([alarm], now, tz, { awayDays: awayDays ?? [] })?.at ?? onceAt(alarm, now, tz, awayDays ?? [])
  if (at === null) return { when: quietWords(alarm, now, tz, awayDays), until: null, skipped }
  return { when: ringWords(at, now, tz, clock24), until: inWords(at, now), skipped }
}

// ---- ringing ------------------------------------------------------------------------

export type RingNow = {
  id: string
  state: 'ringing' | 'snoozed'
  /** Totem's backup rings it on the satellite: it has no snooze, only Stop. */
  backup: boolean
  since: number
  until: number | null
  snoozes: number
  /** Nothing was heard: the push was opened within the hour of its automation firing. */
  assumed: boolean
}

/** The backup rings the satellite for at most 15 minutes (home/alarms/engine.ts). */
export const BACKUP_MAX_MS = 15 * 60_000

/** The newest of some ring events. */
export function latestRing(...rings: (AlarmRingState | null | undefined)[]): AlarmRingState | null {
  let best: AlarmRingState | null = null
  for (const r of rings) if (r && Number.isFinite(Date.parse(r.at)) && (!best || Date.parse(r.at) >= Date.parse(best.at))) best = r
  return best
}

/**
 * Whether an alarm rings now. The newest event heard decides (the stream's, the
 * list's `ring`, or this device's own Snooze or Dismiss): a dismissal ends it, a
 * snooze holds until it ends (then nothing, until HA's next ringing event), and the
 * backup rings with no snooze. With nothing heard within the hour, `backupRinging`
 * says the backup rings; and an alarm opened from its push (`opened`) whose automation
 * fired within the hour (`lastTriggered`) is taken to ring. Snooze and dismiss are
 * sent either way; HA ignores them when nothing rings.
 */
export function ringNow(
  alarm: Pick<AlarmSpec, 'id' | 'snooze'> & { backupRinging?: boolean; ring?: AlarmRingState | null },
  { ring, now, opened = false, lastTriggered = null }: { ring?: AlarmRingState | null; now: number; opened?: boolean; lastTriggered?: string | null },
): RingNow | null {
  const heard = latestRing(ring, alarm.ring)
  const at = heard ? Date.parse(heard.at) : NaN
  const fresh = heard !== null && now - at <= RING_MAX_MS
  const make = (state: RingNow['state'], backup: boolean, since: number, extra: Partial<RingNow> = {}): RingNow =>
    ({ id: alarm.id, state, backup, since, until: null, snoozes: heard?.snoozes ?? 0, assumed: false, ...extra })
  if (fresh) {
    if (heard.state === 'dismissed') return null
    if (heard.state === 'snoozed') {
      const until = at + alarm.snooze.minutes * 60_000
      return until > now ? make('snoozed', false, at, { until }) : null
    }
    if (heard.state === 'backup') return alarm.backupRinging || now - at <= BACKUP_MAX_MS ? make('ringing', true, at) : null
    if (heard.state === 'missed') return alarm.backupRinging ? make('ringing', true, at) : null
    return make('ringing', Boolean(alarm.backupRinging), at)
  }
  if (alarm.backupRinging) return make('ringing', true, now)
  if (opened && lastTriggered) {
    const fired = Date.parse(lastTriggered)
    if (Number.isFinite(fired) && now - fired >= 0 && now - fired <= RING_MAX_MS && (!heard || fired > at)) return make('ringing', false, fired, { assumed: true })
  }
  return null
}

// ---- the list -----------------------------------------------------------------------

const cap = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`
type Once = Pick<AlarmSpec, 'time' | 'date'>

/** A one-off whose time has passed. Whether it rang is another question: see `isMissed`. */
export const spentOnce = (alarm: Once, now: number, tz: string): boolean =>
  Boolean(alarm.date) && instantOn(alarm.date as string, alarm.time, tz) <= now

/** The coming ring of a one-off, however far ahead (`nextRing` looks eight days), or null. */
function onceAt(alarm: Ringable, now: number, tz: string, awayDays: string[]): number | null {
  if (!alarm.date || !ringsOn(alarm, alarm.date, { awayDays })) return null
  const at = instantOn(alarm.date, alarm.time, tz)
  return at > now ? at : null
}

/** Why an alarm that is on has no ring coming. */
function quietWords(alarm: Ringable, now: number, tz: string, awayDays: AwayDays): string {
  if (spentOnce(alarm, now, tz)) return 'Already passed'
  if (alarm.date && alarm.skipAway && awayDays?.includes(alarm.date)) return 'Away that day, so it won\'t ring'
  return 'Not ringing this week'
}

/** A new alarm's line under the quick add: "Rings tomorrow at 7:00 AM, in 20 h", or why it will not. */
export const ringsWords = (w: NextWords) => (w.until ? `Rings ${inSentence(w.when)}, ${w.until}` : w.when)

/** What saving an alarm did, for a toast or VoiceOver: "Alarm set for tomorrow at 7:00 AM". */
export const setWords = (w: NextWords) => (w.until ? `Alarm set for ${inSentence(w.when)}` : `Alarm set. ${w.when}`)

type Listed = AlarmSpec & Pick<AlarmView, 'nextAt' | 'missed' | 'backupRinging' | 'ring'>

/**
 * A one-off nobody rang: the bridge says so (`missed`, for good), or a missed event for
 * this very ring was heard, which the bridge repeats for an hour only.
 */
export function isMissed(alarm: Listed, now: number, tz: string, ring?: AlarmRingState | null): boolean {
  if (alarm.enabled || !spentOnce(alarm, now, tz)) return false
  if (alarm.missed === true) return true
  const heard = latestRing(ring, alarm.ring)
  return heard?.state === 'missed' && Date.parse(heard.at) >= instantOn(alarm.date as string, alarm.time, tz)
}

/**
 * Whether an alarm belongs under Past: a one-off that is off, from the same time the day
 * after it was due (a day key stepped in the alarm's zone, so a DST night neither hurries
 * nor holds it). Never one still on (nobody has said it rang), one ringing, snoozed or
 * heard within the hour, or one that was missed. A bridge too old to say `missed` leaves
 * that unknown, so nothing is past there and the list reads as it always did.
 */
export function isPast(alarm: Listed, now: number, tz: string, ring?: AlarmRingState | null): boolean {
  if (!alarm.date || alarm.enabled || alarm.missed !== false || alarm.backupRinging) return false
  if (isMissed(alarm, now, tz, ring)) return false
  const heard = latestRing(ring, alarm.ring)
  if (heard && heard.state !== 'dismissed' && now - Date.parse(heard.at) <= RING_MAX_MS) return false
  return now >= instantOn(addDays(alarm.date, 1), alarm.time, tz)
}

/**
 * When a listed alarm rings next, or null. The bridge's `nextAt` is the word on it; one
 * already passed is worked out here, away days counted. The bridge looks eight days ahead,
 * so its null for a one-off may only mean further off: the alarm's own date decides, at any
 * distance, so a page left open reads the same as that day comes nearer. While the away days
 * are unknown (Home Assistant not reached yet), a null inside the eight days is one of them.
 */
export function ringAt(alarm: Listed, now: number, tz: string, { awayDays = [] as AwayDays } = {}): number | null {
  if (!alarm.enabled) return null
  if (alarm.nextAt === null) {
    const at = onceAt(alarm, now, tz, awayDays ?? [])
    return at !== null && awayDays === null && alarm.skipAway && at <= now + 8 * 86_400_000 ? null : at
  }
  const given = Date.parse(alarm.nextAt)
  return given > now ? given : nextRing([alarm], now, tz, { awayDays: awayDays ?? [] })?.at ?? null
}

export type AlarmGroups = { next: AlarmView | null; on: AlarmView[]; off: AlarmView[]; past: AlarmView[] }

/**
 * The page's order: the alarm that rings next, the others that are on (soonest first),
 * the ones that are off (a missed one first), and the spent one-offs, newest first.
 * Display only: every alarm is in exactly one group, and none is changed.
 */
export function groupAlarms(list: AlarmView[], now: number, tz: string, rings: Record<string, AlarmRingState | null | undefined> = {}, { awayDays = [] as AwayDays } = {}): AlarmGroups {
  const soonest = (a: AlarmView) => ringAt(a, now, tz, { awayDays }) ?? Number.MAX_SAFE_INTEGER
  const byTime = (a: AlarmView, b: AlarmView) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id)
  const on = list.filter((a) => a.enabled).sort((a, b) => soonest(a) - soonest(b) || byTime(a, b))
  const past = list.filter((a) => isPast(a, now, tz, rings[a.id]))
    .sort((a, b) => (b.date as string).localeCompare(a.date as string) || byTime(b, a))
  const missed = (a: AlarmView) => Number(isMissed(a, now, tz, rings[a.id]))
  const off = list.filter((a) => !a.enabled && !past.includes(a)).sort((a, b) => missed(b) - missed(a) || byTime(a, b))
  const next = on.length && ringAt(on[0], now, tz, { awayDays }) !== null ? on[0] : null
  return { next, on: next ? on.slice(1) : on, off, past }
}

/** The days an alarm is for: "Weekdays", "Tomorrow", "Yesterday", "Mon 21 Dec". */
export const daysWords = (alarm: Pick<AlarmSpec, 'days' | 'date'>, today: string) =>
  (alarm.date ? cap(dayWords(alarm.date, today)) : repeatWords(alarm))

export type RowWords = {
  /** The alarm's name: its label, else its days. */
  title: string
  /** The rest in a line, or '' when the title says it all. */
  detail: string
  /** It should have rung and did not. */
  missed: boolean
}

/**
 * An alarm's line in the list. The row shows the time beside it, so the words only say
 * the day. `lead` is the next alarm's row: the day it rings is its title, and its label
 * and days follow. A one-off is never said to have rung: it may have been switched off.
 */
export function rowWords(alarm: AlarmView, now: number, tz: string, { lead = false, clock24 = false, ring = null as AlarmRingState | null, live = null as RingNow | null, awayDays = [] as AwayDays } = {}): RowWords {
  const today = todayKey(now, tz)
  const days = daysWords(alarm, today)
  const at = ringAt(alarm, now, tz, { awayDays })
  const missed = isMissed(alarm, now, tz, ring)
  const skipped = alarm.enabled && alarm.skipNext && alarm.skipNext >= today ? `Skipping ${dayWords(alarm.skipNext, today)}` : null
  // The hour a clock change skips rings at the next one there is: said, since the row's time is not it.
  const moved = at !== null && clockIn(at, tz) !== alarm.time ? ` at ${timeWords(clockIn(at, tz), clock24)}` : ''
  const ringDay = at === null ? null : `${dayWords(todayKey(at, tz), today)}${moved}`
  if (lead && ringDay) {
    return { title: cap(ringDay), detail: [alarm.label, alarm.date ? '' : days, skipped].filter(Boolean).join(' · '), missed: false }
  }
  let state = ''
  // One still on with nothing further to say of it: a one-off that rings before it is turned off.
  if (live && (!alarm.enabled || !ringDay)) state = live.state === 'snoozed' ? 'Snoozed' : 'Ringing now'
  else if (missed) state = 'Missed'
  else if (ringDay) state = skipped ? `${skipped}, then ${ringDay}` : alarm.date ? `Rings ${inWords(at as number, now)}${moved && `,${moved}`}` : `Rings ${ringDay}`
  else if (alarm.enabled) state = skipped ?? quietWords(alarm, now, tz, awayDays)
  else if (spentOnce(alarm, now, tz) && !isPast(alarm, now, tz, ring)) state = 'Already passed'
  return { title: alarm.label || days, detail: [alarm.label ? days : '', state].filter(Boolean).join(' · '), missed }
}

/** The edit that uses a spent one-off again: the same alarm, on, for the next time its clock comes round. */
export const setAgain = (alarm: Pick<AlarmSpec, 'time'>, now: number, tz: string): Pick<AlarmSpec, 'date' | 'enabled'> =>
  ({ date: onceDay(alarm.time, now, tz), enabled: true })

/** What a ringing alarm's card says under its name. */
export function ringingWords(ring: RingNow, tz: string, clock24 = false): string {
  if (ring.state === 'snoozed') return `Snoozed${ring.until ? `. Rings again at ${timeWords(clockIn(ring.until, tz), clock24)}` : ''}`
  if (ring.backup) return 'Backup ringing. Home Assistant missed it, so Totem is ringing the satellite.'
  return `Ringing since ${timeWords(clockIn(ring.since, tz), clock24)}${ring.assumed ? ', from the alert' : ''}`
}

/** The alarm id behind an automation id: `totem_alarm_<id>` or its `_sunrise` ramp; null for any other. */
export function alarmIdOf(automationId: string): string | null {
  const m = /^(?:automation\.)?totem_alarm_([a-z0-9_]{1,60})$/.exec(automationId)
  if (!m) return null
  const id = m[1].replace(/_sunrise$/, '')
  return ID.test(id) ? id : null
}

/** "0.4" → "40%". */
export const percent = (v: number) => `${Math.round(v * 100)}%`

// ---- the form's words -----------------------------------------------------------------

export const SOUND_WORDS: Record<SoundKind, string> = { tone: 'Tone', spotify: 'Spotify', brown: 'Brown noise' }

/** The day a one-off set now would ring: today if the time is still ahead, else tomorrow. */
export function onceDay(time: string, now: number, tz: string): string {
  const today = todayKey(now, tz)
  return /^\d\d:\d\d$/.test(time) && instantOn(today, time, tz) > now ? today : addDays(today, 1)
}

/** "Tone · up to 70% over 3 min · snooze 9 min", what More holds, in a line. */
export function moreSummary(a: AlarmSpec): string {
  const parts = [a.sound.kind === 'spotify' ? `Spotify${a.sound.playlist ? `: ${a.sound.playlist}` : ''}` : SOUND_WORDS[a.sound.kind]]
  parts.push(a.volume.rampMinutes ? `up to ${percent(a.volume.max)} over ${a.volume.rampMinutes} min` : `at ${percent(a.volume.max)}`)
  if (a.sunrise) parts.push(`sunrise ${a.sunrise.minutes} min`)
  parts.push(a.snooze.max ? `snooze ${a.snooze.minutes} min` : 'no snooze')
  if (a.phoneAlert) parts.push('phone alert')
  if (!a.skipAway) parts.push('rings on away days')
  return parts.join(' · ')
}

