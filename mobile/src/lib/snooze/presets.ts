// Snooze options, T3 Code's model: what every snooze menu offers, for chats and for sheet rows.
// One copy for the web and the iPhone app: web/src/snooze/presets.ts is mirrored byte for
// byte to mobile/src/lib/snooze/presets.ts (mobile/src/lib/snooze/shared.test.mjs checks
// it). Pure: no React, React Native or DOM. The bridge checks what it stores with
// chat/snooze-presets.ts, whose rules web/src/snooze/presets.test.ts holds to these.
//
// A preset is a setting, not a time: "in 1 hour" (`after`), "today at 13:00" or "Monday at
// 9:00" (`at` + `day`), or Totem's own "in 3 days at 9:00" (`at` + `inDays`). It turns into
// a wake time when a menu opens (resolveSnoozePresets), stepping calendar days and setting
// the wall-clock time, never adding 24 hours: on the night the clocks change, "now + 24 h"
// lands an hour off, or on the wrong day.

export const MAX_SNOOZE_PRESETS = 8
export const MAX_SNOOZE_PRESET_MINUTES = 30 * 24 * 60
export const MIN_SNOOZE_IN_DAYS = 2
export const MAX_SNOOZE_IN_DAYS = 30
/** A `today` option closer than this is left out, as one already past is. */
export const SNOOZE_TODAY_MARGIN_MS = 60_000

export const SNOOZE_PRESET_DAYS = ['today', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const
export type SnoozePresetDay = (typeof SNOOZE_PRESET_DAYS)[number]

export type SnoozePresetSetting =
  | { kind: 'after'; minutes: number }
  | { kind: 'at'; day: SnoozePresetDay; time: string }
  | { kind: 'at'; inDays: number; time: string }

/** Which menus a list feeds: every chat's, or every task's and sheet row's. */
export type SnoozeList = 'chat' | 'task'

export const DEFAULT_CHAT_SNOOZE_PRESETS: readonly SnoozePresetSetting[] = [
  { kind: 'after', minutes: 60 },
  { kind: 'after', minutes: 180 },
  { kind: 'at', day: 'today', time: '13:00' },
  { kind: 'at', day: 'today', time: '17:30' },
  { kind: 'at', day: 'tomorrow', time: '09:00' },
  { kind: 'at', day: 'monday', time: '09:00' },
]

export const DEFAULT_TASK_SNOOZE_PRESETS: readonly SnoozePresetSetting[] = [
  { kind: 'at', day: 'today', time: '13:00' },
  { kind: 'at', day: 'today', time: '17:30' },
  { kind: 'at', day: 'tomorrow', time: '09:00' },
  { kind: 'at', inDays: 3, time: '09:00' },
  { kind: 'at', inDays: 7, time: '09:00' },
]

export const defaultSnoozePresets = (list: SnoozeList) => (list === 'chat' ? DEFAULT_CHAT_SNOOZE_PRESETS : DEFAULT_TASK_SNOOZE_PRESETS)

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const isWholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

/** One preset as stored, or why it can't be. Unknown keys are refused, so a typo never saves as something else. */
export function snoozePresetError(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Each snooze option must be an object.'
  const v = value as Record<string, unknown>
  const keys = Object.keys(v).sort().join(',')
  if (v.kind === 'after') {
    if (keys !== 'kind,minutes') return 'An "after" snooze option has only kind and minutes.'
    return isWholeIn(v.minutes, 1, MAX_SNOOZE_PRESET_MINUTES) ? null : `Snooze for 1 to ${MAX_SNOOZE_PRESET_MINUTES} minutes (30 days).`
  }
  if (v.kind !== 'at') return 'A snooze option is "after" a while or "at" a time.'
  if (typeof v.time !== 'string' || !TIME.test(v.time)) return 'A snooze time is HH:MM, 00:00 to 23:59.'
  if ('day' in v) {
    if (keys !== 'day,kind,time') return 'An "at" snooze option has a day or a number of days, not both.'
    return (SNOOZE_PRESET_DAYS as readonly unknown[]).includes(v.day) ? null : 'A snooze day is today, tomorrow or a weekday.'
  }
  if (keys !== 'inDays,kind,time') return 'An "at" snooze option needs a day or a number of days.'
  return isWholeIn(v.inDays, MIN_SNOOZE_IN_DAYS, MAX_SNOOZE_IN_DAYS) ? null : `Snooze ${MIN_SNOOZE_IN_DAYS} to ${MAX_SNOOZE_IN_DAYS} days ahead.`
}

/** A whole list as stored: null means the defaults; anything else must be a valid list of at most eight. */
export function snoozePresetsError(value: unknown): string | null {
  if (value === null) return null
  if (!Array.isArray(value)) return 'Snooze options must be a list.'
  if (value.length > MAX_SNOOZE_PRESETS) return `Up to ${MAX_SNOOZE_PRESETS} snooze options.`
  for (const item of value) {
    const error = snoozePresetError(item)
    if (error) return error
  }
  return null
}

/** The list a menu uses: the saved one, else (none saved, or not readable) the defaults. */
export function snoozePresetsOrDefault(value: unknown, list: SnoozeList): readonly SnoozePresetSetting[] {
  return value != null && snoozePresetsError(value) === null ? (value as SnoozePresetSetting[]) : defaultSnoozePresets(list)
}

export function snoozePresetId(setting: SnoozePresetSetting): string {
  if (setting.kind === 'after') return `after:${setting.minutes}`
  return 'inDays' in setting ? `in:${setting.inDays}:${setting.time}` : `at:${setting.day}:${setting.time}`
}

// --- resolving ------------------------------------------------------------------------

/** One row of a snooze menu: what it says, the wake time beside it, and the instant. */
export interface SnoozeChoice { id: string; label: string; when: string; until: number }

const WEEKDAY_INDEX: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 }

export const snoozeTimeLabel = (date: Date) => date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const weekday = (date: Date) => date.toLocaleDateString(undefined, { weekday: 'short' })
const monthDay = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`
const capitalize = (word: string) => word[0].toUpperCase() + word.slice(1)

/** "3 hours", "90 minutes", "2 days": the largest unit that divides evenly. */
export function snoozeDurationWords(minutes: number) {
  if (minutes % (24 * 60) === 0) return plural(minutes / (24 * 60), 'day')
  if (minutes % 60 === 0) return plural(minutes / 60, 'hour')
  return plural(minutes, 'minute')
}

/** How many calendar days ahead an `at` preset wakes: a weekday is its next one after today. */
function daysAhead(setting: Extract<SnoozePresetSetting, { kind: 'at' }>, now: Date) {
  if ('inDays' in setting) return setting.inDays
  if (setting.day === 'today') return 0
  if (setting.day === 'tomorrow') return 1
  return (WEEKDAY_INDEX[setting.day] - now.getDay() + 7) % 7 || 7
}

/** Labels follow the actual day gap, so a Monday option on a Sunday reads "Tomorrow" (T3). */
function presetLabel(setting: SnoozePresetSetting, ahead: number) {
  if (setting.kind === 'after') return `In ${snoozeDurationWords(setting.minutes)}`
  if ('inDays' in setting) return setting.inDays % 7 === 0 ? (setting.inDays === 7 ? 'In a week' : `In ${setting.inDays / 7} weeks`) : `In ${setting.inDays} days`
  if (ahead === 0) {
    const hour = Number(setting.time.slice(0, 2))
    return hour < 12 ? 'This morning' : hour < 17 ? 'This afternoon' : 'This evening'
  }
  if (ahead === 1) return 'Tomorrow'
  if (setting.day === 'monday') return 'Next week'
  return ahead === 7 ? `Next ${capitalize(setting.day)}` : capitalize(setting.day)
}

/** Whole calendar days from one instant's local day to another's (DST-proof: counted at local noon). */
function calendarDaysBetween(from: Date, to: Date) {
  const noon = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime()
  return Math.round((noon(to) - noon(from)) / 86_400_000)
}

/** The wake time for one preset now, or null for a `today` time already past (or under a minute away). */
export function resolveSnoozePreset(setting: SnoozePresetSetting, now: Date, formatTime: (date: Date) => string = snoozeTimeLabel): SnoozeChoice | null {
  let wake: Date
  let ahead = 0
  if (setting.kind === 'after') {
    wake = new Date(now.getTime() + setting.minutes * 60_000)
  } else {
    ahead = daysAhead(setting, now)
    // Calendar days, then the wall-clock time: a DST change moves neither.
    wake = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead, Number(setting.time.slice(0, 2)), Number(setting.time.slice(3)), 0, 0)
    if (wake.getTime() - now.getTime() < SNOOZE_TODAY_MARGIN_MS) return null
  }
  const label = presetLabel(setting, ahead)
  const time = formatTime(wake)
  let when: string
  // A week or more on is a weekday that recurs before it, so it names the date too.
  const dated = () => `${weekday(wake)}, ${monthDay(wake)}, ${time}`
  if (setting.kind === 'at' && 'inDays' in setting) {
    // "In 3 days" names no day, so the wake does.
    when = setting.inDays >= 7 ? dated() : `${weekday(wake)} ${time}`
  } else if (setting.kind === 'after' && calendarDaysBetween(now, wake) >= 7) {
    when = dated()
  } else {
    // Durations and "Next week" don't name the wake day, so a wake on another day shows it (T3).
    const labelNamesDay = setting.kind === 'at' && label !== 'Next week'
    when = labelNamesDay || wake.toDateString() === now.toDateString() ? time : `${weekday(wake)} ${time}`
  }
  return { id: snoozePresetId(setting), label, when, until: wake.getTime() }
}

/** The snooze menu: soonest first, one row per wake minute (T3's resolveSnoozePresets). */
export function resolveSnoozePresets(now: Date, presets: readonly SnoozePresetSetting[], formatTime?: (date: Date) => string): SnoozeChoice[] {
  // By minute, so a duration (which keeps the clock's seconds) and a set time in the same
  // minute tie, and the stable sort keeps whichever comes first in settings.
  const minute = (choice: SnoozeChoice) => Math.floor(choice.until / 60_000)
  const seen = new Set<number>()
  return presets
    .flatMap((setting) => resolveSnoozePreset(setting, now, formatTime) ?? [])
    .sort((a, b) => minute(a) - minute(b))
    .filter((choice) => {
      if (seen.has(minute(choice))) return false
      seen.add(minute(choice))
      return true
    })
}

/** What a menu says when the row picked has passed while it was open (T3's words). */
export function snoozePassedMessage(until: number, formatTime: (date: Date) => string = snoozeTimeLabel) {
  return `${formatTime(new Date(until))} has passed. Choose another time.`
}

/**
 * What `$snooze` says when its time passed before the message went: the message is sent
 * already, so this tells what happened instead of asking for another time.
 */
export function snoozeDroppedMessage(until: number, formatTime: (date: Date) => string = snoozeTimeLabel) {
  return `${formatTime(new Date(until))} had passed, so the chat wasn’t snoozed.`
}

/**
 * A menu row as picked. A duration re-resolves from its setting so it starts at the pick, not at
 * the menu's opening; a set time keeps the wake the menu showed, while that is still ahead (T3).
 */
export function pickSnoozePreset(input: { shown: readonly SnoozeChoice[]; id: string; now: Date; presets: readonly SnoozePresetSetting[] }): SnoozeChoice | undefined {
  const shown = input.shown.find((choice) => choice.id === input.id)
  const ahead = shown && shown.until > input.now.getTime() ? shown : undefined
  const setting = input.presets.find((candidate) => candidate.kind === 'after' && snoozePresetId(candidate) === input.id)
  return (setting && resolveSnoozePreset(setting, input.now)) ?? ahead
}

// --- the settings editor ----------------------------------------------------------------

/** What the editor's "When" picker offers: a duration, a day, or (tasks) a number of days. */
export type SnoozeWhen = 'after' | 'inDays' | SnoozePresetDay

export const SNOOZE_WHEN_LABELS: Record<SnoozeWhen, string> = {
  after: 'In',
  inDays: 'Days ahead',
  today: 'Today',
  tomorrow: 'Tomorrow',
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
  sunday: 'Sunday',
}

/** The picker's choices for a list: chats keep T3's; tasks add "Days ahead" (in N days). A row already that kind keeps it on offer. */
export function snoozeWhenChoices(list: SnoozeList, current?: SnoozeWhen): SnoozeWhen[] {
  const days = [...SNOOZE_PRESET_DAYS]
  return list === 'task' || current === 'inDays' ? ['after', ...days, 'inDays'] : ['after', ...days]
}

export const snoozeWhenOf = (setting: SnoozePresetSetting): SnoozeWhen =>
  setting.kind === 'after' ? 'after' : 'inDays' in setting ? 'inDays' : setting.day

/** Switching "When" keeps what it can: a time stays a time, a duration a duration. */
export function withSnoozeWhen(setting: SnoozePresetSetting, when: SnoozeWhen, memory: { minutes: number; time: string; inDays: number }): SnoozePresetSetting {
  if (when === 'after') return setting.kind === 'after' ? setting : { kind: 'after', minutes: memory.minutes }
  const time = setting.kind === 'at' ? setting.time : memory.time
  if (when === 'inDays') return { kind: 'at', inDays: setting.kind === 'at' && 'inDays' in setting ? setting.inDays : memory.inDays, time }
  return { kind: 'at', day: when, time }
}

export const SNOOZE_UNIT_MINUTES = { minutes: 1, hours: 60, days: 24 * 60 } as const
export type SnoozeUnit = keyof typeof SNOOZE_UNIT_MINUTES

/** A duration in the largest unit that divides it: 180 → 3 hours. */
export function splitSnoozeMinutes(minutes: number): { amount: number; unit: SnoozeUnit } {
  if (minutes % SNOOZE_UNIT_MINUTES.days === 0) return { amount: minutes / SNOOZE_UNIT_MINUTES.days, unit: 'days' }
  if (minutes % SNOOZE_UNIT_MINUTES.hours === 0) return { amount: minutes / SNOOZE_UNIT_MINUTES.hours, unit: 'hours' }
  return { amount: minutes, unit: 'minutes' }
}

const EXTRA_CANDIDATES: readonly SnoozePresetSetting[] = [
  { kind: 'after', minutes: 30 },
  { kind: 'at', day: 'saturday', time: '09:00' },
  { kind: 'after', minutes: 24 * 60 },
  { kind: 'at', inDays: 14, time: '09:00' },
]

/** What "Add option" adds: the first default or common choice not already in the list. */
export function nextSnoozeCandidate(presets: readonly SnoozePresetSetting[], list: SnoozeList): SnoozePresetSetting {
  const used = new Set(presets.map(snoozePresetId))
  const pool = [...defaultSnoozePresets(list), ...EXTRA_CANDIDATES].filter((c) => list === 'task' || !('inDays' in c))
  return pool.find((candidate) => !used.has(snoozePresetId(candidate))) ?? { kind: 'after', minutes: 60 }
}

/** Order is only display order, so a reordered default list is still the defaults. */
export function sameSnoozePresets(left: readonly SnoozePresetSetting[], right: readonly SnoozePresetSetting[]) {
  const ids = (presets: readonly SnoozePresetSetting[]) => presets.map(snoozePresetId).sort().join('|')
  return ids(left) === ids(right)
}

/** Editor rows in the order the menu lists them: soonest wake first, options with no wake right now last. */
export function sortSnoozeRows<K>(presets: readonly SnoozePresetSetting[], keys: readonly K[], now: Date): { presets: SnoozePresetSetting[]; keys: K[] } {
  const order = presets
    .map((preset, index) => ({ index, wake: resolveSnoozePreset(preset, now)?.until ?? null }))
    .sort((a, b) => (a.wake === b.wake ? 0 : a.wake === null ? 1 : b.wake === null ? -1 : a.wake - b.wake))
  return { presets: order.map(({ index }) => presets[index]), keys: order.map(({ index }) => keys[index]) }
}

/** Each row's live reading in the editor: the menu row it makes, or why it isn't in the menu now. */
export type SnoozeRowPreview = { tone: 'menu'; label: string; when: string } | { tone: 'muted'; text: string }

export function snoozeRowPreviews(presets: readonly SnoozePresetSetting[], now: Date, formatTime?: (date: Date) => string): SnoozeRowPreview[] {
  const ids = new Set<string>()
  const wakes = new Set<number>()
  return presets.map((preset) => {
    const resolved = resolveSnoozePreset(preset, now, formatTime)
    if (!resolved) return { tone: 'muted', text: 'Passed for today' }
    if (ids.has(resolved.id)) return { tone: 'muted', text: 'Duplicate of an option above' }
    const minute = Math.floor(resolved.until / 60_000)
    if (wakes.has(minute)) return { tone: 'muted', text: 'Same time as an option above' }
    ids.add(resolved.id)
    wakes.add(minute)
    return { tone: 'menu', label: resolved.label, when: resolved.when }
  })
}

/** "Menu now: In 1 hour · This afternoon · …", naming the time where two rows share a label. */
export function snoozeMenuSummary(presets: readonly SnoozePresetSetting[], now: Date, formatTime?: (date: Date) => string): string {
  const menu = resolveSnoozePresets(now, presets, formatTime)
  if (!menu.length) return 'Menus offer only a custom time.'
  const labels = menu.map((choice) => choice.label)
  const repeated = new Set(labels.filter((label, index) => labels.indexOf(label) !== index))
  return `Menu now: ${menu.map((choice) => (repeated.has(choice.label) ? `${choice.label} ${choice.when}` : choice.label)).join(' · ')}`
}

/** Why a typed amount was changed, or null when it stood: "Up to 30 days", "At least 2 days". */
export function snoozeAmountHint(typed: number, min: number, max: number, unit: string) {
  if (typed > max) return `Up to ${max} ${unit}`
  if (typed < min) return `At least ${min} ${unit}`
  return null
}

/** The hint for a time that is not a whole 24-hour HH:MM. */
export const SNOOZE_TIME_HINT = 'Use 24-hour time, like 13:00'

/**
 * The editor's saved list against the saves still on their way (T3's reconcileSnoozeDraft):
 * a saved list matching one of them acknowledges it and every earlier one, so the editor keeps
 * its rows; anything else came from elsewhere (another device, a refused save) and is adopted.
 */
export function reconcileSnoozeDraft(pending: readonly (readonly SnoozePresetSetting[])[], saved: readonly SnoozePresetSetting[]): { adopt: true } | { adopt: false; pending: SnoozePresetSetting[][] } {
  const key = (list: readonly SnoozePresetSetting[]) => JSON.stringify(list)
  const mine = pending.findIndex((list) => key(list) === key(saved))
  return mine === -1 ? { adopt: true } : { adopt: false, pending: pending.slice(mine + 1).map((list) => [...list]) }
}
