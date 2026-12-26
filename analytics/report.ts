// analytics/report.ts — one section's answer, in the shape every section shares.
//
// A section adds what happened, day by day, to named lines. This works out which days
// were recorded (null when not, 0 when nothing happened), the totals, and a comparison
// that never sets a day still running against a whole one.
import type { DateRange } from './range.ts'
import { datesFrom } from './range.ts'
import { addDays } from '../dates/day-keys.ts'

/**
 * How a range ending today is set against the one before: `same-time` cuts the earlier
 * one's last day at this time of day; `complete-days` leaves the last day out of both,
 * for figures that belong to a day and not a moment. `full` when the range is over.
 */
export type Basis = 'full' | 'same-time' | 'complete-days'

export interface Coverage {
  /** The first and last day anything was recorded; null when nothing ever was. */
  since: string | null
  until: string | null
  /** Stretches inside the range, between those two days, with nothing recorded. */
  gaps: { from: string; to: string }[]
  note: string | null
}

export interface Line {
  id: string
  label: string
  unit: string
  values?: (number | null)[]
  total: number | null
  previousTotal: number | null
  /** The part of `total` that `previousTotal` is measured against; only when it is not all of it. */
  compared?: number | null
  /** The first day this line has data, when that is later than the section's. */
  since?: string
  /** How this line is compared, when that is not how the section is. */
  basis?: Basis
  [extra: string]: unknown
}

export interface Insight { id: string; text: string; n: number }

export interface Report {
  range: { from: string; to: string; days: number; tz: string; partial: boolean }
  previous: { from: string; to: string; basis: Basis } | null
  coverage: Coverage
  dates: string[]
  series: Line[]
  breakdowns: Record<string, unknown>
  insights: Insight[]
}

/** sum: adds up. mean: amounts over weights. max, median: over everything seen. */
type Kind = 'sum' | 'mean' | 'max' | 'median'

interface LineOptions {
  kind?: Kind
  digits?: number
  /** The first day this line was recorded, when the section began earlier; null when it never was. */
  since?: string | null
  /** The first day it can be compared from, when what it counts grew later than it began. */
  compareFrom?: string | null
  /** The last day it can be compared on, when part of what it counts stopped being recorded before the rest. */
  compareUntil?: string | null
  /** Days this line was recorded on; default: every day the section was. */
  recorded?: (day: string) => boolean
  /** `complete-days` for a figure that comes by the day with no time, in a section that is otherwise compared at this time of day. */
  basis?: 'complete-days'
  /** Keep the daily values (always, for a series). */
  values?: boolean
  extra?: Record<string, unknown>
}

class Sum {
  amount = 0
  weight = 0
  seen: number[] | null
  kind: Kind
  constructor(kind: Kind) { this.kind = kind; this.seen = kind === 'median' ? [] : null }
  add(amount: number, weight: number) {
    if (this.kind === 'max') this.amount = this.weight ? Math.max(this.amount, amount) : amount
    else this.amount += amount
    this.weight += weight
    this.seen?.push(amount)
  }
  value(): number | null {
    if (this.kind === 'sum') return this.amount
    if (!this.weight) return null
    if (this.kind === 'mean') return this.amount / this.weight
    if (this.kind === 'max') return this.amount
    const sorted = [...this.seen!].sort((a, b) => a - b)
    const mid = sorted.length >> 1
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  }
}

export interface ReportOptions {
  since?: string | null
  until?: string | null
  /** The section's days with data, when a day inside since..until can have none. */
  recorded?: (day: string) => boolean
  note?: string | null
  basis?: 'same-time' | 'complete-days'
}

export function createReport(range: DateRange, { since = null, until = null, recorded = () => true, note = null, basis = 'same-time' }: ReportOptions = {}) {
  const index = new Map(range.dates.map((day, i) => [day, i]))
  const last = range.to
  const mode: Basis = range.partial ? basis : 'full'
  const asked = range.previous
  // One day still running has no complete day to compare.
  const comparable = (from: string | null, by: Basis) => !!asked && !!from && asked.from >= from && !(by === 'complete-days' && range.days === 1)
  const inside = (day: string) => !!since && day >= since && (!until || day <= until) && recorded(day)

  function line(id: string, label: string, unit: string, options: LineOptions = {}) {
    const { kind = 'sum', digits = 2, extra, recorded: own } = options
    const by: Basis = range.partial ? options.basis ?? mode : mode
    const from = options.since === undefined || !since ? since : options.since && options.since < since ? since : options.since
    const fairFrom = options.compareFrom && from && options.compareFrom > from ? options.compareFrom : from
    const has = (day: string) => !!from && inside(day) && day >= from && (!own || own(day))
    const days: Sum[] = []
    const total = new Sum(kind)
    const compared = new Sum(kind)
    const before = new Sum(kind)
    // Sums over different numbers of recorded days say nothing side by side.
    const whole = by === 'complete-days' ? range.days - 1 : range.days
    const reaches = !options.compareUntil || range.dates[whole - 1] <= options.compareUntil
    const fair = () => reaches && (kind !== 'sum' || (range.dates.slice(0, whole).every(has) && datesFrom(asked!.from, whole).every(has)))
    const round = (v: number | null) => v === null ? null : Math.round(v * 10 ** digits) / 10 ** digits
    return {
      id,
      /** Something on a local day; `minute` when it is known, for a comparison cut at this time of day. */
      add(day: string, amount: number, { minute = null, weight = 1 }: { minute?: number | null; weight?: number } = {}) {
        if (!Number.isFinite(amount) || (kind === 'sum' && !has(day))) return
        const i = index.get(day)
        if (i !== undefined) {
          (days[i] ??= new Sum(kind)).add(amount, weight)
          total.add(amount, weight)
          if (by !== 'complete-days' || day !== last) compared.add(amount, weight)
        } else if (asked && day >= asked.from && day <= asked.to) {
          if (day === asked.to && by === 'complete-days') return
          if (day === asked.to && by === 'same-time' && minute !== null && minute > range.minute) return
          before.add(amount, weight)
        }
      },
      toJSON(withValues = options.values ?? true): Line {
        const values = range.dates.map((day, i) => {
          if (kind !== 'sum') return round(days[i]?.value() ?? null)
          return has(day) ? round(days[i]?.amount ?? 0) : null
        })
        const any = values.some((v) => v !== null)
        const compare = comparable(fairFrom, by) && fair()
        const all = any ? round(total.value()) : null
        const part = by === 'complete-days' ? (any ? round(compared.value()) : null) : all
        return {
          id, label, unit,
          ...(withValues ? { values } : {}),
          total: all,
          previousTotal: compare ? round(before.value()) : null,
          ...(compare && part !== all ? { compared: part } : {}),
          ...(from && from !== since ? { since: from } : {}),
          ...(by !== mode ? { basis: by } : {}),
          ...extra,
        }
      },
    }
  }

  type Handle = ReturnType<typeof line>
  const series: Handle[] = []
  const groups = new Map<string, { lines: Map<string, Handle>; values: boolean }>()
  const breakdowns: Record<string, unknown> = {}
  const insights: Insight[] = []

  return {
    range,
    /** Whether a day is one the section recorded. */
    recorded: inside,
    breakdowns,
    insights,
    series(id: string, label: string, unit: string, options?: LineOptions) {
      const made = line(id, label, unit, options)
      series.push(made)
      return made
    },
    /** A row of a breakdown, made the first time it is named. Rows come out largest first. */
    row(name: string, id: string, label: string, unit: string, options: LineOptions = {}) {
      let group = groups.get(name)
      if (!group) groups.set(name, group = { lines: new Map(), values: !!options.values })
      let made = group.lines.get(id)
      if (!made) group.lines.set(id, made = line(id, label, unit, options))
      return made
    },
    done(): Report {
      for (const [name, { lines, values }] of groups) {
        breakdowns[name] = [...lines.values()].map((l) => l.toJSON(values)).filter((l) => l.total !== null)
          .sort((a, b) => b.total! - a.total! || a.label.localeCompare(b.label))
      }
      const gaps: Coverage['gaps'] = []
      for (const day of range.dates) {
        if (!since || day < since || (until && day > until) || recorded(day)) continue
        const open = gaps[gaps.length - 1]
        if (open && addDays(open.to, 1) === day) open.to = day
        else gaps.push({ from: day, to: day })
      }
      return {
        range: { from: range.from, to: range.to, days: range.days, tz: range.tz, partial: range.partial },
        previous: comparable(since, mode) ? { ...asked!, basis: mode } : null,
        coverage: { since, until, gaps, note },
        dates: range.dates,
        series: series.map((s) => s.toJSON(true)),
        breakdowns,
        insights,
      }
    },
  }
}

export type ReportBuilder = ReturnType<typeof createReport>
