// What the page says of a figure, on screen and to VoiceOver. Pure.
import { amount, amountOf, changeOf, CLOCK, type Line, type Report, type Value } from '../../lib/analytics/report'

/** Whether the change is of the days up to yesterday, while the figure beside it has today in it. */
const upToYesterday = (line: Line) => line.compared !== undefined && line.compared !== line.total

/** How a line moved: "+24% from 1,204", "+3", "+24% up to yesterday"; "" when it cannot be told. */
export function moveOf(line: Line, { from = false } = {}): string {
  const change = changeOf(line)
  if (!change) return ''
  // Beside a total with today in it, "from 40" would read as that total's own beginning.
  if (upToYesterday(line)) return `${change.text} up to yesterday`
  return from && change.by !== 0 && line.unit !== CLOCK && change.text !== 'No change' ? `${change.text} from ${amount(change.before, line.unit)}` : change.text
}

/** The parts that are there, as one spoken label. */
export const spoken = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(', ')

export interface Mark { id: string; label: string; color: string; values: Value[] }
export interface Reading { id: string; label: string; color: string; text: string }

/** What a chart says of one column: its day or hour, and every mark's figure there by name. */
export interface Readable {
  names: string[]
  marks: Mark[]
  unit: string
  /** What an empty value means on a column that was recorded. */
  empty: (mark: Mark, i: number) => string
  unrecorded?: boolean[]
  /** Whether the marks add up to something. */
  stacked: boolean
}

export function readingOf({ names, marks, unit, empty, unrecorded = [], stacked }: Readable, i: number): { name: string; none: boolean; marks: Reading[]; all: string | null } {
  const many = marks.length > 1
  return {
    name: names[i],
    none: !!unrecorded[i],
    marks: marks.map((m) => ({ id: m.id, label: m.label, color: m.color, text: m.values[i] === null ? unrecorded[i] ? 'Not recorded' : empty(m, i) : many ? amount(m.values[i], unit) : amountOf(m.values[i], unit) })),
    all: many && stacked && !unrecorded[i] ? amountOf(marks.reduce((n, m) => n + (m.values[i] ?? 0), 0), unit) : null,
  }
}

/** The parts a list writes out under a column's name. Nothing of a whole that is added up goes without saying; a line at 0 is its figure. */
export const toldOf = (chart: Readable, i: number) => readingOf(chart, i).marks.filter((_, k) => !chart.stacked || chart.marks[k].values[i] !== 0)

export function readAloud(chart: Readable, i: number): string {
  const { name, none, marks, all } = readingOf(chart, i)
  if (none) return `${name}: Not recorded`
  return `${name}: ${spoken(all && `${all} in all`, ...marks.map((m) => marks.length > 1 ? `${m.label} ${m.text}` : m.text))}`
}

/** What a report draws by the day when the days are one: nothing to draw. */
export const isOneDay = (report: Report) => report.range.days === 1
