// Snooze options as the bridge stores them: Settings → Chat › Snooze options (chat
// settings, `snoozePresets`) and Settings → Tasks › Snooze options (task preferences,
// `snoozePresets`). null means the defaults, so a change to the defaults reaches every
// install that never edited its list. The menus turn a preset into a wake time on the
// client (web/src/snooze/presets.ts, byte-copied to the app); this file only checks the
// shape before anything is saved. web/src/snooze/presets.test.ts holds the two to the
// same rules and the same defaults.

export const MAX_SNOOZE_PRESETS = 8
export const MAX_SNOOZE_PRESET_MINUTES = 30 * 24 * 60
export const MIN_SNOOZE_IN_DAYS = 2
export const MAX_SNOOZE_IN_DAYS = 30
export const SNOOZE_PRESET_DAYS = Object.freeze(['today', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'])

export const DEFAULT_CHAT_SNOOZE_PRESETS = Object.freeze([
  { kind: 'after', minutes: 60 },
  { kind: 'after', minutes: 180 },
  { kind: 'at', day: 'today', time: '13:00' },
  { kind: 'at', day: 'today', time: '17:30' },
  { kind: 'at', day: 'tomorrow', time: '09:00' },
  { kind: 'at', day: 'monday', time: '09:00' },
])

export const DEFAULT_TASK_SNOOZE_PRESETS = Object.freeze([
  { kind: 'at', day: 'today', time: '13:00' },
  { kind: 'at', day: 'today', time: '17:30' },
  { kind: 'at', day: 'tomorrow', time: '09:00' },
  { kind: 'at', inDays: 3, time: '09:00' },
  { kind: 'at', inDays: 7, time: '09:00' },
])

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const wholeIn = (value, min, max) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

/** Why one preset can't be stored, or null. Unknown keys are refused, so a typo never saves as something else. */
export function snoozePresetError(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Each snooze option must be an object.'
  const keys = Object.keys(value).sort().join(',')
  if (value.kind === 'after') {
    if (keys !== 'kind,minutes') return 'An "after" snooze option has only kind and minutes.'
    return wholeIn(value.minutes, 1, MAX_SNOOZE_PRESET_MINUTES) ? null : `Snooze for 1 to ${MAX_SNOOZE_PRESET_MINUTES} minutes (30 days).`
  }
  if (value.kind !== 'at') return 'A snooze option is "after" a while or "at" a time.'
  if (typeof value.time !== 'string' || !TIME.test(value.time)) return 'A snooze time is HH:MM, 00:00 to 23:59.'
  if ('day' in value) {
    if (keys !== 'day,kind,time') return 'An "at" snooze option has a day or a number of days, not both.'
    return SNOOZE_PRESET_DAYS.includes(value.day) ? null : 'A snooze day is today, tomorrow or a weekday.'
  }
  if (keys !== 'inDays,kind,time') return 'An "at" snooze option needs a day or a number of days.'
  return wholeIn(value.inDays, MIN_SNOOZE_IN_DAYS, MAX_SNOOZE_IN_DAYS) ? null : `Snooze ${MIN_SNOOZE_IN_DAYS} to ${MAX_SNOOZE_IN_DAYS} days ahead.`
}

/** Why a whole list can't be stored, or null. null itself is fine: it means the defaults. */
export function snoozePresetsError(value) {
  if (value === null) return null
  if (!Array.isArray(value)) return 'Snooze options must be a list.'
  if (value.length > MAX_SNOOZE_PRESETS) return `Up to ${MAX_SNOOZE_PRESETS} snooze options.`
  for (const item of value) {
    const error = snoozePresetError(item)
    if (error) return error
  }
  return null
}

/** A stored list as read back: a copy holding only the known keys, or null (the defaults) for anything unreadable. */
export function readSnoozePresets(value) {
  if (value == null || snoozePresetsError(value) !== null) return null
  return value.map((p) => (p.kind === 'after' ? { kind: 'after', minutes: p.minutes } : 'day' in p ? { kind: 'at', day: p.day, time: p.time } : { kind: 'at', inDays: p.inDays, time: p.time }))
}
