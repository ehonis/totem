// home/alarms/spec.ts — what an alarm is, checked, and when it rings.
//
// An alarm spec is the only thing anyone (the dashboard, an agent) hands the alarm
// engine; the HA automation and script are compiled from it (compile.ts), never
// accepted from outside. So everything here is closed: known fields only, entity ids
// in their canonical form and their own domain, and no text that HA would render as a
// template (a label is spoken, and HA renders templates in a service's data).
//
// Times are local wall-clock times in the owner's time zone. Days are day keys
// (dates/day-keys.ts): the next ring is found by stepping day keys and resolving each
// day's wall-clock time once, never by adding 24 hours to an instant, so a DST night
// neither skips nor doubles a ring (docs/home.md § Alarms).
import { addDays, isDayKey, todayKey, weekdayOf } from '../../dates/day-keys.ts'
import { zonedToUtc } from '../../jobs/schedule.ts'

export const WEEKDAYS = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])
export const SOUNDS = Object.freeze(['tone', 'spotify', 'brown'])
export const MAX_ALARMS = 30

export class AlarmError extends Error {
  declare status: number
  declare code: string
  constructor(message, { status = 400, code = 'bad_alarm' }: { status?: number; code?: string } = {}) {
    super(message)
    this.status = status
    this.code = code
  }
}
const bad = (message) => { throw new AlarmError(message) }

export const ID = /^[a-z0-9][a-z0-9_]{0,39}$/
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
// Spoken and shown: letters, digits, spaces and ordinary punctuation. No braces, %, #
// or backslashes, so nothing in it can be a template wherever HA reads it.
const LABEL = /^[\p{L}\p{N} .,:;!?'’()&+\-/]{0,60}$/u
// A Music Assistant item: a URI (spotify:playlist:…, library://playlist/12) or a name.
const PLAYLIST = /^[\p{L}\p{N} .,:;!?'’()&+\-/_=@]{1,200}$/u
// A playlist named for brown noise is a streamed track; brown noise is the `brown` sound, the local loop.
export const BROWN_NOISE_NAME = /(?<![\p{L}\p{N}])brown(?:ian)?(?:[\s\p{Pd}_+.]|%20){0,10}noises?(?![\p{L}\p{N}])/iu
const entityOf = (domain) => new RegExp(`^${domain}\\.[a-z0-9_]{1,120}$`)
const LIGHT = entityOf('light')
const WEATHER = entityOf('weather')
const CALENDAR = entityOf('calendar')

const KEYS = new Set(['id', 'label', 'enabled', 'time', 'days', 'date', 'sound', 'volume', 'escalate', 'sunrise', 'snooze', 'dismiss', 'skipAway', 'phoneAlert', 'skipNext'])

const num = (v, what, min, max, fallback) => {
  if (v === undefined || v === null) return fallback
  const n = Number(v)
  if (!Number.isFinite(n) || n < min || n > max) bad(`${what} must be a number from ${min} to ${max}`)
  return n
}
const obj = (v, what) => {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) bad(`${what} must be an object`)
  return v
}
const only = (o, keys, what) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${what} has no field ${JSON.stringify(k).slice(0, 40)}`)
}
const ids = (v, re, what, max = 10) => {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > max) bad(`${what} must be a list of at most ${max} entity ids`)
  for (const id of v) if (typeof id !== 'string' || !re.test(id)) bad(`${what}: ${JSON.stringify(id).slice(0, 80)} is not a ${re.source.split('\\')[0].slice(1)} entity id`)
  return [...new Set(v)]
}

/** A new alarm's id from its time and a few random letters: `wake_0630_k3f9`. */
export function newAlarmId(time, rand = Math.random) {
  const tail = Array.from({ length: 4 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(rand() * 31)]).join('')
  return `wake_${String(time || '').replace(':', '')}_${tail}`.replace(/[^a-z0-9_]/g, '')
}

/**
 * Checks and fills in an alarm spec. Throws AlarmError (400) naming the first problem.
 * `previous` is the stored alarm an edit replaces (fields not given keep their value).
 */
export function normalizeAlarm(input, { previous = null, now = new Date(), tz, voice }: { previous?: any; now?: Date; tz?: string; voice?: { satellite: string; speaker: string; at?: number } } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('an alarm must be an object')
  for (const k of Object.keys(input)) if (!KEYS.has(k)) bad(`an alarm has no field ${JSON.stringify(k).slice(0, 40)}`)
  const src = { ...(previous || {}), ...input }

  const time = String(src.time ?? '')
  if (!TIME.test(time)) bad('time must be HH:MM, 24-hour, like 06:30')
  const id = src.id ?? newAlarmId(time)
  if (typeof id !== 'string' || !ID.test(id)) bad('id must be 1–40 lower-case letters, digits or _')
  // `totem_alarm_<id>_sunrise` is another alarm's light ramp (compile.ts).
  if (id.endsWith('_sunrise')) bad('id must not end in _sunrise')

  const label = String(src.label ?? '').trim()
  if (!LABEL.test(label)) bad('label must be at most 60 letters, digits, spaces and ordinary punctuation (no braces, %, # or \\)')

  // Exactly one of days (repeating) and date (once). An edit that sets one clears the other.
  let days = Object.hasOwn(input, 'date') && !Object.hasOwn(input, 'days') ? null : src.days ?? null
  let date = Object.hasOwn(input, 'days') && !Object.hasOwn(input, 'date') ? null : src.date ?? null
  if (days !== null) {
    if (!Array.isArray(days) || !days.length) bad('days must be a non-empty list like ["mon","tue"]')
    for (const d of days) if (!WEEKDAYS.includes(d)) bad(`days: ${JSON.stringify(d).slice(0, 20)} is not one of ${WEEKDAYS.join(', ')}`)
    days = WEEKDAYS.filter((d) => days.includes(d))
  }
  if (date !== null && !isDayKey(date)) bad('date must be a day, YYYY-MM-DD')
  if ((days === null) === (date === null)) bad('give either days (repeating) or date (once), not both')

  const s = obj(src.sound, 'sound')
  only(s, ['kind', 'playlist'], 'sound')
  const kind = s.kind ?? 'tone'
  if (!SOUNDS.includes(kind)) bad(`sound.kind must be one of ${SOUNDS.join(', ')}`)
  let playlist = null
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

  let sunrise = null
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
  const dismiss = {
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

  let skipNext = src.skipNext ?? null
  if (skipNext !== null && !isDayKey(skipNext)) bad('skipNext must be a day, YYYY-MM-DD, or null')
  // A skip for a day already gone means nothing; drop it so the compiled automation stays small.
  if (skipNext && tz && skipNext < todayKey(now, tz)) skipNext = null

  const bool = (value, what, fallback) => {
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'boolean') bad(`${what} must be true or false`)
    return value
  }

  const enabled = bool(src.enabled, 'enabled', true)
  voice ??= previous?.voice
  const rescheduled = previous && (date !== previous.date || time !== previous.time)
  if (voice?.at && rescheduled) {
    voice = { satellite: voice.satellite, speaker: voice.speaker }
  }
  if (enabled && date && tz && (voice?.at ?? instantOn(date, time, tz)) <= now.getTime()) bad(`${date} ${time} has already passed`)

  return {
    ...(voice ? { voice } : {}),
    id,
    label,
    enabled,
    time,
    days,
    date,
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

export function normalizeVoiceAlarm(item, targets, now, tz) {
  if (!item || typeof item !== 'object') bad('What time should the alarm ring?')
  let { minutes, time, date, days, label } = item
  if (date === '') date = null
  if (time === '') time = null
  if (Array.isArray(days)) days = days.length ? days.map((d) => String(d).toLowerCase()) : null
  const voice = { ...targets }
  if (minutes != null) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440 || time != null || date != null || days != null) {
      throw new AlarmError('Give a duration of one minute to one day, or a clock time.')
    }
    voice.minutes = minutes
    voice.at = Math.ceil(now / 1000) * 1000 + minutes * 60_000
    time = new Date(voice.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz })
    date = todayKey(voice.at, tz)
  }
  if (typeof time === 'string' && /^\d:\d\d$/.test(time)) time = '0' + time
  if (typeof time !== 'string' || !TIME.test(time)) throw new AlarmError('What time should the alarm ring?')
  if (date == null && days == null) {
    const today = todayKey(now, tz)
    date = instantOn(today, time, tz) > now ? today : addDays(today, 1)
  }
  try {
    return normalizeAlarm({ label, time, date, days, skipAway: days != null }, { now: new Date(now), tz, voice })
  } catch (e) {
    if (!(e instanceof AlarmError)) throw e
    if (e.message.startsWith('label')) bad('What short name should I use for the alarm?')
    if (e.message.endsWith('already passed')) bad('That time has passed. When should I wake you?')
    bad('Which day should the alarm ring?')
  }
}

export const voiceKey = (a) => JSON.stringify([a.time, a.date, a.days, a.voice?.at, a.voice?.satellite, a.label])

/** An immediate retry after an uncertain answer keeps the original wake instant. */
export function planVoiceAlarms(checked, stored, now, tz) {
  const existing = stored.filter((a) => a.enabled && a.voice && !a.voice.edited && !a.skipNext)
  const selected = new Map()
  const fresh = []
  const ids = new Set(stored.map((a) => a.id))
  for (const alarm of checked) {
    if (alarm.date && (alarm.voice.at ?? instantOn(alarm.date, alarm.time, tz)) <= now) {
      throw new AlarmError('That time just passed. What time should the alarm ring?')
    }
    const key = voiceKey(alarm)
    if (selected.has(key)) continue
    const prior = existing.find((a) => voiceKey(a) === key || (
      alarm.voice.at && a.voice.minutes === alarm.voice.minutes && Math.abs(a.voice.at - alarm.voice.at) <= 15_000
      && a.voice.satellite === alarm.voice.satellite && a.label === alarm.label
    ))
    selected.set(key, prior || alarm)
    if (prior) continue
    if (ids.has(alarm.id)) throw new AlarmError('Alarm id already in use.', { code: 'exists' })
    ids.add(alarm.id)
    fresh.push(alarm)
  }
  const needed = Math.max(0, ids.size - MAX_ALARMS)
  const spent = stored.filter((a) => !a.enabled && a.date && a.voice?.spentAt && !a.voice.edited && a.voice.spentAt < now - 86_400_000)
    .sort((a, b) => a.voice.spentAt - b.voice.spentAt).slice(0, needed)
  if (spent.length < needed) throw new AlarmError('The alarm list is full. Remove old alarms in Totem and try again.')
  return { alarms: [...selected.values()], fresh, spent }
}

/** A short description: "Weekdays 06:30", "Once on 2026-12-01 07:00". */
export function describeAlarm(a) {
  const when = a.date ? `Once on ${a.date}` : a.days.length === 7 ? 'Every day'
    : a.days.join(',') === 'mon,tue,wed,thu,fri' ? 'Weekdays'
      : a.days.join(',') === 'sun,sat' ? 'Weekends' : a.days.map((d) => d[0].toUpperCase() + d.slice(1)).join(' ')
  return `${a.label ? `${a.label}: ` : ''}${when} ${a.time}`
}

// ---- when it rings ----------------------------------------------------------------

/** The instant `hhmm` happens on `dayKey` in `tz`: a time a spring-forward night skips moves past the gap; a repeated one is its first. */
export function instantOn(dayKey, hhmm, tz) {
  const [year, month, day] = dayKey.split('-').map(Number)
  const [hour, minute] = hhmm.split(':').map(Number)
  return zonedToUtc({ year, month, day, hour, minute }, tz)
}

/** Whether the alarm is set for `dayKey` at all (its days or date), ignoring skips and away days. */
export function setFor(alarm, dayKey) {
  return alarm.date ? alarm.date === dayKey : alarm.days.includes(WEEKDAYS[weekdayOf(dayKey)])
}

/** Whether HA's automation would ring on `dayKey`: set for it, enabled, not skipped, not an away day it skips. */
export function ringsOn(alarm, dayKey, { awayDays = [] } = {}) {
  if (!alarm.enabled || !setFor(alarm, dayKey)) return false
  if (alarm.skipNext === dayKey) return false
  if (alarm.skipAway && awayDays.includes(dayKey)) return false
  return true
}

/**
 * Rings of one alarm whose instant is in [from, to], oldest first, as
 * `{ alarmId, dayKey, at }` (`at` in ms). Day keys are stepped one by one.
 */
export function ringsBetween(alarm, from, to, tz, { awayDays = [] } = {}) {
  const out = []
  let key = addDays(todayKey(new Date(from), tz), -1)
  const last = addDays(todayKey(new Date(to), tz), 1)
  for (; key <= last; key = addDays(key, 1)) {
    if (!ringsOn(alarm, key, { awayDays })) continue
    const at = alarm.voice?.at ?? instantOn(key, alarm.time, tz)
    if (at >= from && at <= to) out.push({ alarmId: alarm.id, dayKey: key, at })
  }
  return out
}

/** The next ring of any alarm strictly after `from` within `horizonDays`, or null. */
export function nextRing(alarms, from, tz, { awayDays = [], horizonDays = 8 } = {}) {
  let best = null
  for (const alarm of alarms) {
    const next = ringsBetween(alarm, from + 1, from + horizonDays * 86_400_000, tz, { awayDays })[0]
    if (next && (!best || next.at < best.at)) best = next
  }
  return best
}

/** The day this alarm next rings on (for skip-next), or null. */
export function nextRingDay(alarm, from, tz, opts = {}) {
  return nextRing([alarm], from, tz, opts)?.dayKey ?? null
}
