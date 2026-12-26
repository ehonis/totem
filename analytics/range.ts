// analytics/range.ts — the days an analytics request asks about.
//
// A range is two local day keys, both included. The previous one is as many days again,
// ending the day before. Every day is stepped as a calendar date, so a week the clocks
// change in still has seven. docs/analytics.md → The dated API.
import { addDays, isDayKey, todayKey } from '../dates/day-keys.ts'
import { localParts } from '../jobs/schedule.ts'

export const MAX_DAYS = 400
const QUARTER_HOUR = 15 * 60_000

export interface DateRange {
  from: string
  to: string
  days: number
  tz: string
  /** `to` is today, which is not over. */
  partial: boolean
  today: string
  /** The local minute of the day it is now. */
  minute: number
  now: number
  dates: string[]
  /** As many days again, ending the day before `from`; null when no comparison was asked for. */
  previous: { from: string; to: string } | null
}

const refuse = (message: string) => Object.assign(new Error(message), { status: 400 })

/** How many days `to` is after `from`. */
export const daysAfter = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)

export const datesFrom = (from: string, days: number) => Array.from({ length: days }, (_, i) => addDays(from, i))

export function parseRange(query: { from?: string | null; to?: string | null; compare?: string | null }, { now = Date.now(), tz }: { now?: number; tz: string }): DateRange {
  const { from, to, compare } = query
  if (!isDayKey(from) || !isDayKey(to)) throw refuse('from and to must be days, as YYYY-MM-DD')
  if (compare && compare !== 'previous') throw refuse('compare can only be "previous"')
  const today = todayKey(now, tz)
  if (from > to) throw refuse('from is after to')
  if (to > today) throw refuse('to is in the future')
  const days = daysAfter(from, to) + 1
  if (days > MAX_DAYS) throw refuse(`a range can be at most ${MAX_DAYS} days`)
  const { hour, minute } = localParts(now, tz)
  return {
    from, to, days, tz, today, now,
    partial: to === today,
    minute: hour * 60 + minute,
    dates: datesFrom(from, days),
    previous: compare ? { from: addDays(from, -days), to: addDays(from, -1) } : null,
  }
}

/** Local day, hour and minute of a time. One lookup serves each quarter hour, since zones only change on one. */
export function localClock(tz: string) {
  const slots = new Map<number, { day: string; hour: number; minute: number }>()
  return (ms: number) => {
    const slot = Math.floor(ms / QUARTER_HOUR)
    let start = slots.get(slot)
    if (!start) {
      const p = localParts(slot * QUARTER_HOUR, tz)
      start = { day: todayKey(slot * QUARTER_HOUR, tz), hour: p.hour, minute: p.hour * 60 + p.minute }
      if (slots.size > 100_000) slots.clear()
      slots.set(slot, start)
    }
    return { day: start.day, hour: start.hour, minute: start.minute + Math.floor((ms - slot * QUARTER_HOUR) / 60_000) }
  }
}

/** The instant a local day begins, which need not be a multiple of 24 hours from the next. */
export function dayStart(day: string, tz: string) {
  // Zones run from 12 hours behind UTC to 14 ahead.
  let lo = Date.parse(day) / QUARTER_HOUR - 15 * 4
  let hi = Date.parse(day) / QUARTER_HOUR + 13 * 4
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (todayKey(mid * QUARTER_HOUR, tz) < day) lo = mid
    else hi = mid
  }
  return hi * QUARTER_HOUR
}
