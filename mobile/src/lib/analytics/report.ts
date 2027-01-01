// What a section's answer says, in words and figures: docs/analytics.md → The dated API.
// Pure; its only import is the date module beside it.
import { dayLabel, readable, spanLabel } from './range'

/** `null` is a day that was not recorded, `0` one where nothing happened. */
export type Value = number | null
type Basis = 'full' | 'same-time' | 'complete-days'

export interface Line {
  id: string
  label: string
  unit: string
  values?: Value[]
  total: Value
  previousTotal: Value
  /** The part of `total` that `previousTotal` is set against, when it is not all of it. */
  compared?: Value
  /** The first day this line has data, when that is later than the section's. */
  since?: string
  basis?: Basis
  [extra: string]: any
}

export interface Report {
  range: { from: string; to: string; days: number; tz: string; partial: boolean }
  previous: { from: string; to: string; basis: Basis } | null
  coverage: { since: string | null; until: string | null; gaps: { from: string; to: string }[]; note: string | null }
  dates: string[]
  series: Line[]
  breakdowns: Record<string, any>
  insights: { id: string; text: string; n: number }[]
}

const NONE: Line = { id: '', label: '', unit: '', total: null, previousTotal: null }
export const lineOf = (report: Report, id: string): Line => report.series.find((l) => l.id === id) ?? { ...NONE, id }
export const rowsOf = (report: Report, name: string): Line[] => Array.isArray(report.breakdowns[name]) ? report.breakdowns[name] : []

// ---- figures ---------------------------------------------------------------------------

const count = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 })
const tidy = (n: number, digits = 1) => String(Number(n.toFixed(digits)))

/** Minutes from the midnight a night ends after; before it is negative. */
export const CLOCK = 'minutes from midnight'
/** Units that are part of the figure itself, and so are not said again after it. */
const SAID = ['percent', 'hours', 'days', 'ms', 'usd', 'kWh', CLOCK]
/** Whether a unit is only ever counted in whole ones, for an axis. */
export const isWhole = (unit: string) => !SAID.includes(unit)

function clock(minutes: number) {
  const at = ((Math.round(minutes) % 1440) + 1440) % 1440
  return `${Math.floor(at / 60) % 12 || 12}:${String(at % 60).padStart(2, '0')} ${at < 720 ? 'AM' : 'PM'}`
}

function dollars(n: number) {
  const size = Math.abs(n)
  const digits = size >= 1000 || !size ? 0 : 2
  const text = size > 0 && size < .01 ? '<$0.01' : `$${size.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
  return n < 0 ? `−${text}` : text
}

/** An amount as it is read: "1,204", "78%", "3.4 h", "820 ms", "1.2M", "$12.40", "11:05 PM". */
export function amount(n: Value | undefined, unit = ''): string {
  if (n === null || n === undefined) return '–'
  if (unit === 'percent') return `${tidy(n, Math.abs(n) < 10 ? 1 : 0)}%`
  if (unit === 'hours') return n > 0 && n < 1 ? `${Math.max(1, Math.round(n * 60))} min` : `${tidy(n, n < 100 ? 1 : 0)} h`
  if (unit === 'days') return n > 0 && n < 1 ? amount(n * 24, 'hours') : `${tidy(n, n < 100 ? 1 : 0)} ${tidy(n) === '1' ? 'day' : 'days'}`
  if (unit === 'usd') return dollars(n)
  if (unit === 'kWh') return `${tidy(n, n < 1 ? 2 : n < 100 ? 1 : 0)} kWh`
  if (unit === CLOCK) return clock(n)
  if (unit === 'ms') return n >= 3_600_000 ? `${tidy(n / 3_600_000)} h` : n >= 60_000 ? `${tidy(n / 60_000)} min` : n >= 1000 ? `${tidy(n / 1000)} s` : `${Math.round(n)} ms`
  if (unit === 'tokens') return n >= 999_500_000 ? `${tidy(n / 1e9)}B` : n >= 999_500 ? `${tidy(n / 1e6)}M` : n >= 1000 ? `${tidy(n / 1000, n < 10_000 ? 1 : 0)}K` : count(n)
  return count(n)
}

/** An amount with what it counts: "1 reply", "12 replies". */
export function amountOf(n: Value | undefined, unit: string): string {
  if (n === null || n === undefined) return 'Not recorded'
  if (SAID.includes(unit)) return amount(n, unit)
  const word = n !== 1 ? unit : unit.endsWith('ies') ? `${unit.slice(0, -3)}y` : unit === 'pull requests' ? 'pull request' : unit.replace(/s$/, '')
  return `${amount(n, unit)} ${word}`.trim()
}

export interface Change { now: number; before: number; by: number; text: string }

/** Shares are read as whole percentages, so they move by whole points; only a small move needs more. */
function points(sign: string, size: number) {
  const n = tidy(size, size < 1 ? 1 : 0)
  return `${sign}${n} ${n === '1' ? 'point' : 'points'}`
}

/**
 * How a line moved against the days before it; null when it cannot be told. Never works from
 * `total` when only part of it was compared: that would set today's running day against a whole
 * one. A share of a handful says nothing, so small counts move by an amount and not a percentage.
 */
export function changeOf(line: Pick<Line, 'total' | 'previousTotal' | 'compared' | 'unit'>): Change | null {
  const before = line.previousTotal
  const now = line.compared !== undefined ? line.compared : line.total
  if (before === null || before === undefined || now === null || now === undefined) return null
  const by = now - before
  const sign = by > 0 ? '+' : '−'
  const size = Math.abs(by)
  let text: string
  if (line.unit === 'percent') text = size < 0.05 ? 'No change' : points(sign, size)
  // A move is not one when its amounts read the same, or when it is itself too small to be read.
  else if (!by || ['usd', 'kWh'].includes(line.unit) && (amount(now, line.unit) === amount(before, line.unit) || size < .005)) text = 'No change'
  // A time of day has no share: 11 PM is not a third more than 8.
  else if (line.unit === CLOCK) text = `${amount(size / 60, 'hours')} ${by > 0 ? 'later' : 'earlier'}`
  else if (before >= 10 || line.unit === 'ms') {
    const share = before ? (size / before) * 100 : 0
    text = !before ? `${sign}${amount(size, line.unit)}` : `${sign}${share < 1 ? Math.max(.1, Number(share.toFixed(1))) : count(Math.round(share))}%`
  } else text = `${sign}${amount(size, line.unit)}`
  return { now, before, by, text }
}

/** How far past chance a move is, for putting the ones that matter first; 0 when it is too small to mention. */
export function weightOf(line: Line): number {
  const change = changeOf(line)
  if (!change) return 0
  const size = Math.abs(change.by)
  if (line.unit === 'percent') return size >= 5 ? size / 4 : 0
  const sum = change.now + change.before
  if (sum < 10 || size / Math.max(change.before, 1) < 0.15) return 0
  // Tokens come by the thousand: their counts say nothing about chance, only their share does.
  if (line.unit === 'tokens') return size / sum * 12
  const weight = size / Math.sqrt(sum)
  return weight >= 1.5 ? weight : 0
}

// ---- what was recorded -----------------------------------------------------------------

/** Whether a section, or a line of it that began later, has anything for a day. */
export function recordedOn({ coverage: { since, until, gaps } }: Report, day: string, lineSince?: string) {
  return !!since && day >= (lineSince && lineSince > since ? lineSince : since) && !(until && day > until) && !gaps.some((g) => day >= g.from && day <= g.to)
}

export type Standing =
  /** Nothing was ever recorded. */ 'never'
  /** All of the range is before the first record or after the last. */ | 'outside'
  /** The days are recorded and nothing happened on them. */ | 'nothing'
  | 'some'

export function standing(report: Report, lines: Line[] = report.series): Standing {
  const { since, until } = report.coverage
  if (!since) return 'never'
  if (!report.dates.some((day) => recordedOn(report, day))) return 'outside'
  if (report.range.to < since || (until && report.range.from > until)) return 'outside'
  return lines.some((l) => l.total) ? 'some' : 'nothing'
}

export const listed = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

/** What part of the range is missing, one sentence each; none when every day is recorded. */
export function missing(report: Report, today: string): string[] {
  const { range, coverage: { since, until, gaps } } = report
  if (!since) return []
  const out: string[] = []
  if (since > range.from && since <= range.to) out.push(`Records begin ${dayLabel(since, today)}.`)
  if (until && until < range.to && until >= range.from) out.push(`Last recorded ${dayLabel(until, today)}.`)
  if (gaps.length) {
    const named = gaps.slice(0, 3).map((g) => spanLabel(g, today))
    if (gaps.length > 3) named.push(`${gaps.length - 3} more ${gaps.length === 4 ? 'stretch' : 'stretches'}`)
    out.push(`Not recorded: ${listed(named)}.`)
  }
  const later = new Map<string, string[]>()
  for (const line of report.series) if (line.since && line.since > range.from) later.set(line.since, [...(later.get(line.since) ?? []), line.label])
  for (const [day, labels] of later) out.push(day > range.to
    ? `Not yet recorded ${inDays(range, today)}: ${listed(labels)}.`
    : `Recorded only from ${dayLabel(day, today)}: ${listed(labels)}.`)
  return out
}

/** Where in time a report's figures are, at the end of a sentence. */
export const inDays = (range: { to: string; days: number }, today: string) => range.days > 1 ? 'in these days' : range.to === today ? 'today' : 'on this day'

/** What the changes are measured against. */
export function comparison(report: Report, today: string): string {
  const { previous, range, coverage: { since } } = report
  if (!previous) {
    if (range.days === 1 && range.partial && since && since < range.from) return 'Today is compared once it is over.'
    if (report.breakdowns.partial || report.breakdowns.comparisonFailed) return ''
    if (report.breakdowns.comparisonMissing) return 'Some computers lack data for the full comparison period.'
    return since ? `No comparison: records begin ${dayLabel(since, today)}, too late for the days before these.` : ''
  }
  const lines = compared(report)
  if (!lines.length) return 'No comparison: some of these days, or of the ones before them, were not recorded.'
  // A figure that comes by the day is set against whole days, whatever the section does.
  const whole = previous.basis === 'same-time' ? lines.filter((l) => l.basis === 'complete-days') : []
  const totals = report.series.includes(lines[0]) ? '' : ' The totals have no comparison, since not everything in them was recorded on all of those days.'
  return against(report, today) + leftOut(whole.map((l) => l.label)) + totals
}

/** The lines set against the days before: the section's own or, when none of those could be, the rows of its lists. */
function compared({ series, breakdowns }: Report): Line[] {
  const known = (lines: unknown[]) => (lines as Line[]).filter((l) => typeof l?.previousTotal === 'number')
  const own = known(series)
  return own.length ? own : known(Object.values(breakdowns).flatMap((of) => Array.isArray(of) ? of : []))
}

const leftOut = (what: string[]) => what.length ? ` Today is left out of ${listed(what)}.` : ''

function against({ previous, range }: Report, today: string) {
  const span = `Compared with ${spanLabel(previous!, today)}`
  if (previous!.basis === 'complete-days') return `${span}. Today is left out until it is over.`
  if (previous!.basis === 'same-time') return range.days === 1 ? `${span}, up to this time of day.` : `${span}, up to this time on the last day.`
  return `${span}.`
}

/** What changes from several sections are measured against; "" when none was compared. */
export function comparisons(sections: { label: string; report: Report }[], today: string): string {
  const told = sections.filter(({ report: r }) => r.previous && compared(r).length)
  const whole = told.filter(({ report: r }) => r.previous!.basis === 'complete-days')
  const cut = told.find(({ report: r }) => r.previous!.basis !== 'complete-days')
  if (!cut) return told.length ? against(told[0].report, today) : ''
  return against(cut.report, today) + leftOut(whole.map((s) => s.label))
}

const REFUSED = /[^.]*\bdid not answer\b[^.]*\.\s*/

/** The bridge's own sentence for days a source would not answer for, which another try can fill in; "" when there are none. */
export const refusal = (report: Report) => REFUSED.exec(report.coverage.note ?? '')?.[0].trim() ?? ''

/** What to say of a refusal beside the figures: when these days are all here, only that the ones before them are missing; "" when nothing is compared with those. */
export function unanswered(report: Report): string {
  const said = refusal(report)
  const [main] = report.series
  if (report.breakdowns.partial === true || report.breakdowns.comparisonFailed) return said
  if (!said || !main?.values?.every((v) => v !== null)) return said
  return report.previous && main.previousTotal === null ? `${said.split(' did not answer')[0]} did not answer for every day before these, so there is no comparison.` : ''
}

/** The same figures with nothing set against them. */
export function uncompared(report: Report): Report {
  if (report.breakdowns.comparisonFailed) return { ...report, coverage: { ...report.coverage, note: null }, breakdowns: { ...report.breakdowns, comparisonFailed: false } }
  if (!report.previous) return report
  const plain = (rows: any[]) => rows.map((l) => l?.previousTotal === undefined ? l : { ...l, previousTotal: null })
  return { ...report, previous: null, series: plain(report.series), breakdowns: Object.fromEntries(Object.entries(report.breakdowns).map(([name, of]) => [name, Array.isArray(of) ? plain(of) : of])) }
}

/** What else there is to know about the figures. */
export const noteOf = (report: Report, today: string) => readable((report.coverage.note ?? '').replace(REFUSED, ''), today)

/** A habit by name, with its group's when another has the same. */
export const habitName = (h: Line, all: Line[]) => h.parentId && all.some((o) => o !== h && o.label === h.label) ? `${h.label} (${all.find((o) => o.id === h.parentId)?.label ?? 'in a group'})` : h.label

// ---- lines side by side ----------------------------------------------------------------

/** The hues lines are told apart by, checked for colour blindness in this order on the darkest and lightest pages. */
export const HUES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#9085e9']
export const REST_HUE = '#6b7385'

/**
 * A hue for each line, by what it is and never by its rank: one that was on screen a moment ago
 * keeps its own, so stepping back a week repaints nothing. A new one takes the first that is free.
 */
export function paint(before: ReadonlyMap<string, string>, ids: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const id of ids) { const hue = before.get(id); if (hue && ![...out.values()].includes(hue)) out.set(id, hue) }
  for (const id of ids) if (!out.has(id)) out.set(id, HUES.find((hue) => ![...out.values()].includes(hue)) ?? REST_HUE)
  return out
}

/** Several lines as one, day by day. How it moved is known only when that is known of each. */
export function addUp(id: string, label: string, unit: string, lines: Line[]): Line {
  const known = lines.filter((l) => l.total !== null)
  const sum = (pick: (l: Line) => Value | undefined) => known.reduce((n, l) => n + (pick(l) ?? 0), 0)
  const compared = known.some((l) => l.compared !== undefined)
  return {
    id, label, unit,
    ...(lines.length && lines.every((l) => l.values) ? { values: lines[0].values!.map((_, i) => lines.every((l) => l.values![i] === null) ? null : lines.reduce((n, l) => n + (l.values![i] ?? 0), 0)) } : {}),
    total: known.length ? sum((l) => l.total) : null,
    previousTotal: known.length && known.every((l) => l.previousTotal !== null) ? sum((l) => l.previousTotal) : null,
    ...(compared ? { compared: sum((l) => l.compared === undefined ? l.total : l.compared) } : {}),
  }
}

/** A line counted in minutes, in hours. */
export function inHours(line: Line): Line {
  const of = (v: Value) => v === null ? null : v / 60
  return { ...line, unit: 'hours', values: line.values?.map(of), total: of(line.total), previousTotal: of(line.previousTotal), ...(line.compared === undefined ? {} : { compared: of(line.compared) }) }
}

/** The largest lines, and the rest added up in one. */
export function largest(lines: Line[], most: number, rest: string): Line[] {
  const some = lines.filter((l) => l.values && l.total)
  if (some.length <= most) return some
  const others = some.slice(most - 1)
  return [...some.slice(0, most - 1), addUp('rest', `${others.length} ${rest}`, others[0].unit, others)]
}

/**
 * Round steps for an axis: at most five or six, whole when what is counted is. It starts at
 * nothing unless a `least` is given, for readings that never come near it: a weight, a pace.
 */
export function ticks(most: number, whole = true, least = 0): number[] {
  if (!(most > least)) { if (!least) return [0, 1]; most = least + Math.abs(least) * .01; least -= Math.abs(least) * .01 }
  const rough = (most - least) / 4
  const size = 10 ** Math.floor(Math.log10(rough))
  let gap = [1, 2, 2.5, 5, 10].map((m) => m * size).find((m) => m >= rough - 1e-9)!
  if (whole) gap = Math.max(1, Math.ceil(gap))
  const first = Math.floor(least / gap + 1e-9)
  const out = [Number((first * gap).toPrecision(12))]
  while (out[out.length - 1] < most - 1e-9) out.push(Number(((first + out.length) * gap).toPrecision(12)))
  return out
}
