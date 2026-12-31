import React, { useCallback, useId, useRef, useState } from 'react'
import { Hi, ChartBarIcon, TableCellsIcon } from '../icons'
import { useAnalytics } from './useReport'
import { dayLabel, longDayLabel } from './range'
import { fitting, HOURS, hourSpan, labelled, stretches } from './plot'
import { REST_HUE, amount, amountOf, isWhole, recordedOn, ticks, type Line, type Report, type Value } from './report'
import './plot.css'

export interface Mark { id: string; label: string; color: string; values: Value[] }

/** The width a chart is drawn at, followed as panels beside the page are dragged. */
function useWidth() {
  const [width, set] = useState(640)
  const watching = useRef<ResizeObserver | null>(null)
  const ref = useCallback((node: HTMLElement | null) => {
    watching.current?.disconnect()
    watching.current = null
    if (!node) return
    const read = () => { const w = node.clientWidth; if (w) set(w) }
    read()
    if (typeof ResizeObserver === 'undefined') return
    watching.current = new ResizeObserver(read)
    watching.current.observe(node)
  }, [])
  return [ref, width] as const
}

const TOP = 8
const FOOT = 24

interface PlotProps {
  /** What the chart shows, for a screen reader and the keyboard. */
  name: string
  marks: Mark[]
  unit: string
  kind?: 'columns' | 'lines'
  /** Each column's full name, and its short one for the axis. */
  names: string[]
  axis: string[]
  /** What an empty value means on a day. */
  empty: (mark: Mark, i: number) => string
  renderValues?: (i: number) => React.ReactNode
  firstLineOnTop?: boolean
  /** Columns with nothing recorded at all. */
  unrecorded?: boolean[]
  /** The column still filling up. */
  running?: number | null
  height?: number
  most?: number
  picked?: number | null
  onPick?: (i: number) => void
}

export function Plot({ name, marks, unit, kind = 'columns', names, axis, empty, renderValues, firstLineOnTop, unrecorded = [], running = null, height = 190, most, picked = null, onPick }: PlotProps) {
  const [ref, width] = useWidth()
  const [at, setAt] = useState<number | null>(null)
  const hatch = useId()
  const count = names.length
  const stacked = kind === 'columns'
  const sums = names.map((_, i) => marks.reduce((n, m) => n + (m.values[i] ?? 0), 0))
  const top = most ?? Math.max(0, ...(stacked ? sums : marks.flatMap((m) => m.values.map((v) => v ?? 0))))
  // A column's length is its amount, so columns start at nothing. A line of readings far above it need not.
  const readings = stacked || most ? [] : marks.flatMap((m) => m.values.filter((v): v is number => v !== null))
  const lowest = readings.length ? Math.min(...readings) : 0
  const least = lowest < 0 || lowest > top / 2 ? lowest : 0
  const scale = ticks(top, isWhole(unit) && marks.every((m) => m.values.every((v) => v === null || Number.isInteger(v))), least)
  const peak = scale[scale.length - 1]
  const tick = (t: number) => amount(t, unit).replace(/\.00$/, '')
  const gutter = Math.max(...scale.map((t) => tick(t).length)) * 7.6 + 12
  const inner = Math.max(40, width - gutter)
  const step = inner / count
  const plot = height - TOP - FOOT
  const y = (v: number) => TOP + plot * (1 - (v - scale[0]) / (peak - scale[0]))
  const x = (i: number) => gutter + (i + .5) * step
  const bar = Math.min(24, Math.max(1, step - (step > 7 ? 2 : step > 3 ? 1 : 0)))
  const from = (clientX: number, box: DOMRect) => Math.min(count - 1, Math.max(0, Math.floor((clientX - box.left - gutter) / step)))
  const shown = at ?? picked
  const read = (i: number) => {
    const texts = marks.map((m) => `${marks.length > 1 ? `${m.label} ` : ''}${m.values[i] === null ? empty(m, i) : amountOf(m.values[i], unit)}`)
    return `${names[i]}: ${unrecorded[i] ? 'Not recorded' : texts.join(', ')}`
  }
  // The last label ends at the chart's edge, half its width nearer the one before.
  const room = Math.max(...axis.map((t) => t.length)) * 9.9 + 10
  const last = count - 1
  const drag = useRef(false)

  return <div className="an-plot" ref={ref} style={{ height }}
    onPointerMove={(e) => { if (e.pointerType === 'mouse' || drag.current) setAt(from(e.clientX, e.currentTarget.getBoundingClientRect())) }}
    onPointerDown={(e) => {
      drag.current = true
      setAt(from(e.clientX, e.currentTarget.getBoundingClientRect()))
    }}
    onPointerUp={() => { drag.current = false }}
    onPointerLeave={() => { drag.current = false; setAt(null) }}
    onClick={(e) => { if (onPick) onPick(from(e.clientX, e.currentTarget.getBoundingClientRect())) }}>
    <svg width={width} height={height} aria-hidden="true">
      <defs><pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" className="an-hatch" /></pattern></defs>
      {scale.map((t) => <g key={t}>
        <line x1={gutter} x2={width} y1={y(t)} y2={y(t)} className={t === Math.max(0, scale[0]) ? 'an-base' : 'an-rule'} />
        <text x={gutter - 8} y={y(t)} dy=".32em" textAnchor="end">{tick(t)}</text>
      </g>)}
      {stretches(unrecorded).map(([a, b]) => <g key={a} data-gap={`${a}-${b}`}>
        <rect x={gutter + a * step} width={(b - a + 1) * step} y={TOP} height={plot} fill={`url(#${hatch})`} />
        {(b - a + 1) * step > 96 && <text x={gutter + (a + b + 1) / 2 * step} y={TOP + plot / 2} dy=".32em" textAnchor="middle" className="an-gap-name">Not recorded</text>}
      </g>)}
      {shown !== null && <rect x={gutter + shown * step} width={step} y={TOP} height={plot} className="an-at" />}
      {stacked ? names.map((_, i) => {
        let under = 0
        const parts = marks.filter((m) => m.values[i])
        return <g key={i} opacity={i === running ? .6 : undefined}>{parts.map((m, n) => {
          const v = m.values[i]!
          const bottom = y(under) - (n && bar > 3 ? 2 : 0)
          under += v
          const h = Math.max(1, bottom - y(under))
          const r = n === parts.length - 1 ? Math.min(4, bar / 2, h) : 0
          const left = x(i) - bar / 2
          return <path key={m.id} fill={m.color} d={`M${left} ${bottom}v${r - h}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`} />
        })}</g>
      }) : (firstLineOnTop ? [...marks].reverse() : marks).map((m) => <g key={m.id} stroke={m.color} fill="none">
        <path strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" d={m.values.map((v, i) => v === null ? '' : `${m.values[i - 1] == null ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('')} />
        {m.values.map((v, i) => v !== null && (i === shown || (m.values[i - 1] == null && m.values[i + 1] == null)) && <circle key={i} cx={x(i)} cy={y(v)} r="4" fill={m.color} className="an-dot" />)}
      </g>)}
      {labelled(fitting(count, step, room).map((i) => ({ i, at: x(i), half: axis[i].length * 3.3 })), gutter, width).map(({ i, x, anchor }) =>
        <text key={i} x={x} y={height - 5} textAnchor={anchor}>{axis[i]}</text>)}
    </svg>
    <input type="range" min={0} max={last} value={shown ?? last} aria-label={name} aria-valuetext={read(shown ?? last)}
      onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setAt(shown ?? last) }} onBlur={() => setAt(null)}
      onChange={(e) => setAt(Number(e.target.value))}
      onKeyDown={(e) => { if (e.key === 'Escape' && at !== null) { e.stopPropagation(); setAt(null) } else if (onPick && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onPick(shown ?? last) } }} />
    {at !== null && <div className="an-tip" style={x(at) > width / 2 ? { right: width - x(at) + step / 2 + 8 } : { left: x(at) + step / 2 + 8 }}>
      <b>{names[at]}</b>
      {unrecorded[at] ? <p>Not recorded</p> : renderValues ? renderValues(at) : <>
        {marks.filter((m) => marks.length < 8 || m.values[at]).map((m) => <p key={m.id}>
          {marks.length > 1 && <i style={{ background: m.color }} />}<span>{m.values[at] === null ? empty(m, at) : marks.length > 1 ? amount(m.values[at], unit) : amountOf(m.values[at], unit)}</span>{marks.length > 1 && <em>{m.label}</em>}
        </p>)}
        {stacked && marks.length > 1 && <p className="an-tip-total"><span>{amount(sums[at], unit)}</span><em>In all</em></p>}
      </>}
      {onPick && !unrecorded[at] && !renderValues && <p className="an-tip-hint">Click to list them</p>}
    </div>}
  </div>
}

function Table({ marks, unit, names, empty, unrecorded = [], first, stacked }: Pick<PlotProps, 'marks' | 'unit' | 'names' | 'empty' | 'unrecorded'> & { first: string; stacked: boolean }) {
  const order = names.map((_, i) => first === 'Day' ? names.length - 1 - i : i)
  return <div className="an-table-scroll" tabIndex={0} role="group" aria-label="Figures">
    <table className="an-table">
      <thead><tr><th scope="col">{first}</th>{marks.map((m) => <th key={m.id} scope="col">{m.label}</th>)}{stacked && marks.length > 1 && <th scope="col">In all</th>}</tr></thead>
      <tbody>{order.map((i) => <tr key={i}>
        <th scope="row">{names[i]}</th>
        {marks.map((m) => <td key={m.id} className={m.values[i] === null ? 'none' : undefined}>{m.values[i] === null ? unrecorded[i] ? 'Not recorded' : empty(m, i) : amount(m.values[i], unit)}</td>)}
        {stacked && marks.length > 1 && <td>{unrecorded[i] ? '' : amount(marks.reduce((n, m) => n + (m.values[i] ?? 0), 0), unit)}</td>}
      </tr>)}</tbody>
    </table>
  </div>
}

/** A titled chart with its key, and the same figures as a table in its place. */
export function Framed({ title, note, actions, marks = [], table: figures, children }: {
  title: string
  note?: React.ReactNode
  actions?: React.ReactNode
  /** What the colours stand for; none for one line, or when rows beside the chart say it. */
  marks?: Pick<Mark, 'id' | 'label' | 'color'>[]
  table: React.ReactNode
  children: React.ReactNode
}) {
  const [table, show] = useState(false)
  return <section className="an-figure" aria-label={title}>
    <div className="an-title">
      <h2>{title}</h2>
      {actions}
      <button className="icon-btn small" aria-pressed={table} aria-label={`${title}: ${table ? 'show the chart' : 'show a table'}`} title={table ? 'Show the chart' : 'Show a table'} onClick={() => show(!table)}>
        <Hi icon={table ? ChartBarIcon : TableCellsIcon} size={16} />
      </button>
    </div>
    {note && <p className="an-quiet">{note}</p>}
    {!table && marks.length > 1 && <ul className="an-key">{marks.map((m) => <li key={m.id}><i style={{ background: m.color }} />{m.label}</li>)}</ul>}
    {table ? figures : children}
  </section>
}

const Figure = ({ plot, first, keyed = true, ...rest }: { title: string; note?: React.ReactNode; actions?: React.ReactNode; plot: PlotProps; first: string; keyed?: boolean }) =>
  <Framed {...rest} marks={keyed ? plot.marks : []}
    table={<Table marks={plot.marks} unit={plot.unit} names={plot.names} empty={plot.empty} unrecorded={plot.unrecorded} first={first} stacked={plot.kind !== 'lines'} />}>
    <Plot {...plot} />
  </Framed>

/** Lines by the day. A day not recorded is hatched and says so; one with nothing on it is empty. */
export function DayChart({ report, title, lines, hues, unit, kind = 'columns', note, actions, height, most, none = 'Not recorded', picked = null, onPick, keyed }: {
  report: Report
  title: string
  lines: Line[]
  hues?: Map<string, string>
  unit?: string
  kind?: 'columns' | 'lines'
  note?: React.ReactNode
  actions?: React.ReactNode
  height?: number
  most?: number
  /** What an empty value means on a day that was recorded: an average of nothing is not a gap. */
  none?: string | ((today: boolean) => string)
  picked?: string | null
  onPick?: (day: string) => void
  /** False when rows beside the chart carry its colours. */
  keyed?: boolean
}) {
  const { today } = useAnalytics()
  const { dates } = report
  const running = report.range.partial ? dates.length - 1 : null
  const marks = lines.map((l) => ({ id: l.id, label: l.label, color: hues?.get(l.id) ?? (l.id === 'rest' ? REST_HUE : 'var(--accent)'), values: l.values! }))
  const emptyAt = (id: string, i: number) => {
    const line = lines.find((l) => l.id === id)!
    return !recordedOn(report, dates[i], line.since) ? 'Not recorded' : typeof none === 'string' ? none : none(i === running)
  }
  return <Figure title={title} note={note} actions={actions} keyed={keyed} first="Day" plot={{
    name: /by day$/i.test(title) ? title : `${title} by day`, marks, unit: unit ?? lines[0]?.unit ?? '', kind, height, most, running,
    names: dates.map((d, i) => longDayLabel(d, today) + (i === running ? ', so far' : '')),
    axis: dates.map((d) => dayLabel(d, today).replace(/, \d+$/, '')),
    empty: (m, i) => emptyAt(m.id, i),
    unrecorded: dates.map((_, i) => lines.every((l) => l.values![i] === null && emptyAt(l.id, i) === 'Not recorded')),
    picked: picked && dates.includes(picked) ? dates.indexOf(picked) : null,
    onPick: onPick && ((i) => onPick(dates[i])),
  }} />
}

/** The whole range folded onto one day. */
export const HourChart = ({ title, hours, unit, note }: { title: string; hours: number[]; unit: string; note?: string }) =>
  <Figure title={title} note={note} first="Hour" plot={{
    name: `${title}`, marks: [{ id: 'hours', label: unit[0].toUpperCase() + unit.slice(1), color: 'var(--accent)', values: hours }], unit, height: 130,
    names: HOURS.map((_, i) => hourSpan(i)), axis: HOURS, empty: () => 'None',
  }} />

/** A line's days in the width of a word: which ones, not how many. Days not recorded have no baseline. */
export function Spark({ report, line, color = 'var(--accent)', most, full }: { report: Report; line: Line; color?: string; most?: number; /** At or over this the day is marked. */ full?: number }) {
  const values = line.values ?? []
  if (values.length < 2) return null
  const top = most ?? Math.max(1, ...values.map((v) => v ?? 0))
  return <svg className="an-spark" viewBox={`0 0 ${values.length} 20`} preserveAspectRatio="none" aria-hidden="true">
    {values.map((v, i) => <React.Fragment key={i}>
      {(v !== null || recordedOn(report, report.dates[i], line.since)) && <rect x={i} width="1" y="19" height="1" className="an-spark-base" />}
      {!!v && <rect x={i + .08} width=".84" y={19 - Math.max(1, Math.min(1, v / top) * 18)} height={Math.max(1, Math.min(1, v / top) * 18)} fill={full !== undefined && v >= full ? 'var(--red)' : color} />}
    </React.Fragment>)}
  </svg>
}

