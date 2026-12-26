// The Feed's day: from 4:00 AM to the next 4:00 AM in the owner's time zone, like
// the habit check-in. Built from day keys and wall-clock times, never from an
// instant plus 24 hours: on the nights the clocks move, "now + 24 h" lands on the
// wrong day (AGENTS.md › Gotchas › Build a date table from day keys).
import { addDays } from '../dates/day-keys.ts'
import { localParts, zonedToUtc } from '../jobs/schedule.ts'

export const RESET_HOUR = 4

const pad = (n: number) => String(n).padStart(2, '0')

/** The Feed day `now` falls in: today's date from 4:00 AM, yesterday's before it. */
export function feedDayKey(now: number, tz: string, resetHour = RESET_HOUR): string {
  const p = localParts(now, tz)
  const key = `${p.year}-${pad(p.month)}-${pad(p.day)}`
  return p.hour < resetHour ? addDays(key, -1) : key
}

/** When the Feed day `dayKey` begins: its date at 4:00 AM local time. */
export function feedDayStart(dayKey: string, tz: string, resetHour = RESET_HOUR): number {
  const [year, month, day] = dayKey.split('-').map(Number)
  return zonedToUtc({ year, month, day, hour: resetHour, minute: 0 }, tz)
}

/** The next reset after `now`: the start of the Feed day after the current one. */
export function nextReset(now: number, tz: string, resetHour = RESET_HOUR): number {
  return feedDayStart(addDays(feedDayKey(now, tz, resetHour), 1), tz, resetHour)
}
