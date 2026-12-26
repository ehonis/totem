// Wrapped's weeks, from day keys in the owner's time zone (never an instant plus
// 7 × 24 hours; AGENTS.md › Gotchas › Build a date table from day keys).
import { addDays, todayKey, weekdayOf } from '../../dates/day-keys.ts'
import { zonedToUtc } from '../../jobs/schedule.ts'

export interface Range {
  /** First day, inclusive. */
  from: string
  /** Last day, inclusive. */
  to: string
  /** Local midnight at the start of `from`. */
  startMs: number
  /** Local midnight after `to`. */
  endMs: number
}

const midnight = (key: string, tz: string) => {
  const [year, month, day] = key.split('-').map(Number)
  return zonedToUtc({ year, month, day, hour: 0, minute: 0 }, tz)
}

export function rangeOf(from: string, to: string, tz: string): Range {
  return { from, to, startMs: midnight(from, tz), endMs: midnight(addDays(to, 1), tz) }
}

/**
 * The week a Sunday wrap covers: Monday to Sunday, the latest one that has ended by
 * the end of today. On a Sunday that is this week; on any other day, last week.
 * Its key is its Monday.
 */
export function wrapWeek(now: number, tz: string): Range & { key: string } {
  const today = todayKey(now, tz)
  const sunday = addDays(today, -weekdayOf(today))
  const monday = addDays(sunday, -6)
  return { key: monday, ...rangeOf(monday, sunday, tz) }
}

/** The last seven days through today, for a wrap asked for on demand. */
export function rollingWeek(now: number, tz: string): Range {
  const today = todayKey(now, tz)
  return rangeOf(addDays(today, -6), today, tz)
}

/** The day key an instant falls on. */
export const dayOf = (ms: number, tz: string) => todayKey(ms, tz)
