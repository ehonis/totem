// The dates Analytics shows: which days are asked for, stepping through them, and what they
// are called. Pure and without imports, so the iPhone app can take it byte for byte.
//
// Days are `YYYY-MM-DD` keys in the owner's time zone and are stepped as calendar dates, never
// as 24 hours, so a week the clocks change in still has seven.

export type Unit = 'day' | 'week' | 'month' | '30d' | '90d' | 'custom'

export interface View {
  unit: Unit
  /** The day the period ends with, or any day of the month; null is today, and stays today tomorrow. */
  on: string | null
  /** Only for custom dates, which end on `on`. */
  from: string | null
  /** Set beside the days before it. */
  compare: boolean
}

export interface Range { from: string; to: string; days: number }

export const UNITS: { id: Unit; label: string }[] = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: '30d', label: '30 days' },
  { id: '90d', label: '90 days' },
  { id: 'custom', label: 'Custom' },
]
export const DEFAULT_VIEW: View = { unit: '30d', on: null, from: null, compare: true }
/** The most days the bridge answers for at once. */
export const MAX_DAYS = 400

const ROLLING: Partial<Record<Unit, number>> = { day: 1, week: 7, '30d': 30, '90d': 90 }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** From Sunday, as `Date` numbers them. */
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const at = (day: string) => new Date(`${day}T00:00:00Z`)
const key = (date: Date) => date.toISOString().slice(0, 10)
const parts = (day: string) => day.split('-').map(Number)

/** A real calendar day: 2026-02-31 is not one. */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = at(value)
  return !Number.isNaN(date.getTime()) && key(date) === value
}

export function addDays(day: string, n: number) {
  const date = at(day)
  date.setUTCDate(date.getUTCDate() + n)
  return key(date)
}

/** How many days `to` is after `from`. */
export const daysAfter = (from: string, to: string) => Math.round((at(to).getTime() - at(from).getTime()) / 86_400_000)

/** Today where the owner is, whatever zone this device is in. */
export function todayIn(tz: string | null, now: Date = new Date()) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' } as const
  let format: Intl.DateTimeFormat
  try { format = new Intl.DateTimeFormat('en-US', { ...options, timeZone: tz || undefined }) } catch { format = new Intl.DateTimeFormat('en-US', options) }
  const part = Object.fromEntries(format.formatToParts(now).map((p) => [p.type, p.value]))
  return `${part.year}-${part.month}-${part.day}`
}

const monthStart = (day: string) => `${day.slice(0, 8)}01`
function monthEnd(day: string) {
  const [year, month] = parts(day)
  return key(new Date(Date.UTC(year, month, 0)))
}

/** The days a view covers. Nothing in it is ever after today. */
export function rangeOf(view: View, today: string): Range {
  const end = view.on && view.on < today ? view.on : today
  if (view.unit === 'custom' && view.from && view.from <= end) return { from: view.from, to: end, days: daysAfter(view.from, end) + 1 }
  if (view.unit === 'month') {
    const from = monthStart(end)
    const last = monthEnd(end)
    const to = last < today ? last : today
    return { from, to, days: daysAfter(from, to) + 1 }
  }
  const days = ROLLING[view.unit] ?? 30
  return { from: addDays(end, 1 - days), to: end, days }
}

const ending = (day: string, today: string) => day < today ? day : null

/** The view's period in another size, ending where it ends now. */
export function withUnit(view: View, unit: Unit, today: string): View {
  const range = rangeOf(view, today)
  if (unit === 'custom') return { ...view, unit, from: range.from, on: range.to }
  return { ...view, unit, from: null, on: ending(range.to, today) }
}

/** Whether there is anything after this period to step to. */
export const canGoForward = (view: View, today: string) => rangeOf(view, today).to < today

/** One period back or forward. Forward stops at today, with the period's full length. */
export function step(view: View, by: -1 | 1, today: string): View {
  const range = rangeOf(view, today)
  if (view.unit === 'month') return { ...view, on: ending(by < 0 ? addDays(range.from, -1) : monthEnd(addDays(monthEnd(range.to), 1)), today) }
  const moved = addDays(range.to, by * range.days)
  const to = moved < today ? moved : today
  if (view.unit === 'custom') return { ...view, from: addDays(to, 1 - range.days), on: to }
  return { ...view, on: ending(to, today) }
}

/** The same length of time, ending today. */
export function toToday(view: View, today: string): View {
  if (view.unit !== 'custom') return { ...view, on: null }
  return { ...view, from: addDays(today, 1 - rangeOf(view, today).days), on: today }
}

/** What is wrong with two chosen days; null when nothing is. */
export function checkDates(from: string, to: string, today: string): string | null {
  if (!isDay(from) || !isDay(to)) return 'Choose a start and an end date.'
  if (from > to) return 'The start date is after the end date.'
  if (to > today) return 'The end date is after today.'
  if (daysAfter(from, to) + 1 > MAX_DAYS) return `Choose ${MAX_DAYS} days or fewer.`
  return null
}

// ---- names -----------------------------------------------------------------------------

const short = (month: number) => MONTHS[month - 1].slice(0, 3)

/** "Dec 5", with the year when it is not this one. */
export function dayLabel(day: string, today: string) {
  const [year, month, date] = parts(day)
  return `${short(month)} ${date}${day.slice(0, 4) === today.slice(0, 4) ? '' : `, ${year}`}`
}

/** "April", with the year when it is not this one, for a month as `YYYY-MM`. */
export const monthLabel = (month: string, today: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]}${month.slice(0, 4) === today.slice(0, 4) ? '' : ` ${month.slice(0, 4)}`}`

/** "Fri, Dec 5": a day in a chart's readout or a table. */
export const longDayLabel = (day: string, today: string) => `${WEEKDAYS[at(day).getUTCDay()].slice(0, 3)}, ${dayLabel(day, today)}`

/** "Dec 5 – 11", "Nov 26 – Dec 25", "Dec 26, 2025 – Jan 24, 2026". */
export function spanLabel({ from, to }: { from: string; to: string }, today: string) {
  if (from === to) return dayLabel(from, today)
  const [fromYear, fromMonth, fromDate] = parts(from)
  const [toYear, toMonth, toDate] = parts(to)
  if (fromYear !== toYear) return `${short(fromMonth)} ${fromDate}, ${fromYear} – ${short(toMonth)} ${toDate}, ${toYear}`
  const end = dayLabel(to, today)
  return `${short(fromMonth)} ${fromDate} – ${fromMonth === toMonth ? end.slice(4) : end}`
}

/** What a view's period is called: "Today", "Fri, Dec 5", "November", "Dec 5 – 11". */
export function rangeLabel(view: View, today: string) {
  const range = rangeOf(view, today)
  if (view.unit === 'month') return MONTHS[parts(range.to)[1] - 1] + (range.to.slice(0, 4) === today.slice(0, 4) ? '' : ` ${range.to.slice(0, 4)}`)
  if (range.days === 1) return range.to === today ? 'Today' : range.to === addDays(today, -1) ? 'Yesterday' : longDayLabel(range.to, today)
  return spanLabel(range, today)
}

/** What the two steps are called, for the buttons' names. */
export const unitName: Record<Unit, string> = { day: 'day', week: 'week', month: 'month', '30d': '30 days', '90d': '90 days', custom: 'period' }

/** Day keys in a sentence of the bridge's, as people write them. */
export const readable = (text: string, today: string) => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) => isDay(day) ? dayLabel(day, today) : day)

// ---- the address bar -------------------------------------------------------------------

/** A view from an address's query. Anything that is not a real view reads as the default. */
export function readView(search: string): View {
  const query = new URLSearchParams(search)
  const compare = query.get('compare') !== 'off'
  const unit = UNITS.find((u) => u.id === query.get('range'))?.id ?? DEFAULT_VIEW.unit
  const on = query.get(unit === 'custom' ? 'to' : 'on')
  const from = query.get('from')
  if (unit !== 'custom') return { unit, on: isDay(on) ? on : null, from: null, compare }
  if (isDay(from) && isDay(on) && checkDates(from, on, on) === null) return { unit, on, from, compare }
  return { ...DEFAULT_VIEW, compare }
}

/** A view as a query, "" for the default one. Reading and writing it again changes nothing. */
export function viewQuery(view: View): string {
  const query = new URLSearchParams()
  if (view.unit !== DEFAULT_VIEW.unit) query.set('range', view.unit)
  if (view.unit === 'custom') { query.set('from', view.from!); query.set('to', view.on!) } else if (view.on) query.set('on', view.on)
  if (!view.compare) query.set('compare', 'off')
  const text = query.toString()
  return text ? `?${text}` : ''
}
