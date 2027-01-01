import React, { useState } from 'react'
import { ArrowPathIcon, Hi, WarnIcon } from '../icons'
import { amount, changeOf, CLOCK, comparison, inDays, missing, noteOf, recordedOn, standing, unanswered, type Line, type Report } from './report'
import { addDays, dayLabel, MAX_DAYS, spanLabel } from './range'
import { useAnalytics, type Loaded } from './useReport'

/** How a line moved, said only when it can be; the title has both figures. */
export function Change({ line, report, bare = false }: { line: Line; report: Report; bare?: boolean }) {
  const change = changeOf(line)
  if (!change || !report.range) return null
  const before = `${amount(change.before, line.unit)} before`
  return <span className="an-change" title={`${amount(change.now, line.unit)}, ${before}`}>{change.text}{!bare && change.by !== 0 && line.unit !== CLOCK && change.text !== 'No change' && <span> from {amount(change.before, line.unit)}</span>}</span>
}

/** The Change column of a table: its heading and a row's cell, or neither when no row can be compared. */
export const changes = (report: Report, lines: Line[]) => lines.some((l) => changeOf(l))
  ? { head: ['Change'], cell: (line: Line) => [<Change bare line={line} report={report} />] }
  : { head: [], cell: () => [] }

export interface FigureItem { label: string; line: Line; value?: string; note?: React.ReactNode }

/** The section's headline figures, each with how it moved. */
export const Figures = ({ report, items }: { report: Report; items: FigureItem[] }) =>
  <dl className="an-figures">{items.map(({ label, line, value, note }) => <div key={label}>
    <dt>{label}</dt>
    <dd><strong>{value ?? amount(line.total, line.unit)}</strong>{note ? <span className="an-change">{note}</span> : <Change line={line} report={report} />}</dd>
  </div>)}</dl>

export interface RowItem {
  id: string
  label: string
  /** Real identifiers (a tool's name) are set as code. */
  code?: boolean
  color?: string
  note?: string
  /** A bar's share of the longest, 0 to 1, or a small chart. */
  bar?: number
  mini?: React.ReactNode
  cells: React.ReactNode[]
}

/** Ranked rows. With `onSelect`, a row shows its days in the chart beside it. */
export function Rows({ title, head, rows, first = 8, selected = null, onSelect, actions, empty }: {
  title: string
  head: string[]
  rows: RowItem[]
  first?: number
  selected?: string | null
  onSelect?: (id: string | null) => void
  actions?: React.ReactNode
  empty?: string
}) {
  const [all, showAll] = useState(false)
  const shown = all ? rows : rows.filter((r, i) => i < first || r.id === selected)
  return <section className="an-rows" aria-label={title}>
    <div className="an-title"><h2>{title}</h2>{actions}</div>
    {!rows.length ? <p className="an-quiet">{empty ?? 'Nothing here.'}</p> : <div className="an-grid" role="table" aria-label={title} style={{ '--cells': head.length } as React.CSSProperties}>
      <div className="an-line an-head" role="row"><span role="columnheader"><span className="sr-only">Name</span></span>{head.map((h) => <span role="columnheader" key={h}>{h}</span>)}</div>
      {shown.map((row) => {
        const name = <>
          <span className="an-name">{row.color && <i style={{ background: row.color }} />}{row.code ? <code>{row.label}</code> : <span title={row.label}>{row.label}</span>}{row.note && <small>{row.note}</small>}</span>
          {row.mini ?? (row.bar !== undefined && <span className="an-track"><i style={{ width: `${Math.max(row.bar * 100, row.bar ? 1 : 0)}%`, background: row.color }} /></span>)}
        </>
        const on = selected === row.id
        return <div className={`an-line${on ? ' on' : ''}`} role="row" key={row.id}>
          <span role="cell">{onSelect ? <button className="an-pick" aria-pressed={on} onClick={() => onSelect(on ? null : row.id)}>{name}</button> : name}</span>
          {row.cells.map((cell, i) => <span role="cell" key={i}>{cell}</span>)}
        </div>
      })}
    </div>}
    {rows.length > shown.length || all && rows.length > first ? <button className="btn compact an-more" onClick={() => showAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button> : null}
  </section>
}

export const Choice = <T extends string>({ name, options, value, onChange }: { name: string; options: [T, string][]; value: T; onChange: (value: T) => void }) =>
  <div className="cal-viewswitch an-choice" role="group" aria-label={name}>{options.map(([id, label]) =>
    <button key={id} className={`seg${value === id ? ' active' : ''}`} aria-pressed={value === id} onClick={() => onChange(id)}>{label}</button>)}</div>

export const Failed = ({ what, retry }: { what: string; retry: () => void }) =>
  <div className="an-state" role="alert"><h2><WarnIcon size={15} />{what} didn’t load</h2>
    <p>Totem couldn’t work these figures out. Check that it is running, then try again.</p>
    <button className="btn" onClick={retry}><Hi icon={ArrowPathIcon} size={15} />Try again</button></div>

/** The shape of what is coming, so nothing jumps when it does. */
export const Waiting = ({ what, small = false }: { what: string; small?: boolean }) =>
  <div className={`an-waiting${small ? ' small' : ''}`} role="status"><span className="sr-only">Loading {what}…</span>{!small && <div><i /><i /><i /><i /></div>}<b /></div>

/** Days a source refused, in the bridge's words, and another try at them. */
export const Refused = ({ report, state: { retry, loading } }: { report: Report; state: Loaded }) =>
  <p className="an-warn" role="alert"><WarnIcon size={14} /><span>{unanswered(report)} <button className="link-btn inline" disabled={loading} onClick={retry}>Try again</button></span></p>

/** Why there is nothing to draw, and where there is something. */
function Nothing({ what, report, state, never, nothing, titled }: { what: string; report: Report; state: Loaded; never: React.ReactNode; nothing?: string; titled: boolean }) {
  const { today, setView, view } = useAnalytics()
  const { since, until } = report.coverage
  const kind = standing(report)
  const when = inDays(report.range, today)
  const heading = (text: string) => titled ? null : <h2>{text}</h2>
  const gaps = missing(report, today)
  const some = report.dates.some((day) => recordedOn(report, day))
  // Not a quiet stretch of days: one nobody answered for.
  if (unanswered(report) && (report.breakdowns.partial === true || ((!since || report.range.to >= since) && (!some || gaps.length)))) {
    return <div className="an-state" role="alert"><h2><WarnIcon size={15} />{some ? `Not all ${what} loaded` : `${what[0].toUpperCase()}${what.slice(1)} didn’t load`}</h2>
      <p>{unanswered(report)}{some && !report.breakdowns.partial && ` ${gaps.join(' ')} ${nothing ? `On the other days, ${nothing[0].toLowerCase()}${nothing.slice(1)}` : 'There were none on the other days.'}`}</p>
      <button className="btn" disabled={state.loading} onClick={state.retry}><Hi icon={ArrowPathIcon} size={15} />Try again</button></div>
  }
  if (kind === 'never') return <div className="an-state">{heading(`No ${what} recorded yet`)}<p>{never}</p></div>
  if (kind === 'outside') {
    const before = !!since && report.range.to < since
    if (!before && !(until && report.range.from > until)) return <div className="an-state">{heading(`Not recorded ${when}`)}<p>There are records of {what} from before and after them.</p></div>
    const day = before ? since! : until!
    // The same length of time, with the nearest records in it.
    const to = before ? [addDays(day, report.range.days - 1), today].sort()[0] : day
    const from = before ? day : addDays(day, 1 - Math.min(report.range.days, MAX_DAYS))
    return <div className="an-state">{heading(`Not recorded ${when}`)}
      <p>{before ? `Records of ${what} begin ${dayLabel(day, today)}.` : `The last record of ${what} is from ${dayLabel(day, today)}.`}</p>
      <button className="btn" onClick={() => setView({ unit: 'custom', from, on: to, compare: view.compare })}>Show {spanLabel({ from, to }, today)}</button></div>
  }
  if (gaps.length) return <div className="an-state">{heading(`No ${what} on the days recorded`)}<p>{gaps.join(' ')}{nothing && <> {nothing}</>}</p></div>
  return <div className="an-state">{heading(`No ${what} ${when}`)}<p>{nothing ?? (report.range.days > 1 ? 'The days were recorded, and nothing happened on them.' : report.range.to === today ? 'Nothing has happened yet.' : 'The day was recorded, and nothing happened on it.')}</p></div>
}

/**
 * One answer in whichever state it is in: loading, failed, never recorded, recorded but not
 * then, nothing in it, partly recorded, or drawn. Every section goes through here.
 */
export function Panel({ state, what, never, nothing, lines, compare = true, titled = false, below = false, children }: {
  state: Loaded
  /** What the section counts, in the middle of a sentence: "tool calls". */
  what: string
  /** How there comes to be something. */
  never: React.ReactNode
  /** Said in place of nothing having happened. */
  nothing?: string
  /** The lines that make it empty when all are 0; default: every series. */
  lines?: (report: Report) => Line[]
  /** It has a heading of its own above it, which a sentence saying there is nothing can follow. */
  titled?: boolean
  /** What is missing is said under the figures, so they stay put from one stretch of days to the next. */
  below?: boolean
  /** Whether to say what the changes are measured against. */
  compare?: boolean
  children: (report: Report) => React.ReactNode
}) {
  const { today, view } = useAnalytics()
  const { report, failed, stale, retry } = state
  const title = what[0].toUpperCase() + what.slice(1)
  if (!report) return failed ? <Failed what={title} retry={retry} /> : <Waiting what={what} />
  const some = standing(report, lines?.(report)) === 'some'
  const gaps = missing(report, today)
  const note = noteOf(report, today)
  const [insight] = report.insights
  const short = <>
    {failed && <p className="an-warn" role="alert"><WarnIcon size={14} /><span>These figures could not be refreshed. <button className="link-btn inline" onClick={retry}>Try again</button></span></p>}
    {some && unanswered(report) && <Refused report={report} state={state} />}
    {some && gaps.length > 0 && <p className="an-partly">{gaps.join(' ')}</p>}
  </>
  return <div className={`an-panel${stale ? ' stale' : ''}`} aria-busy={stale}>
    {!(below && some) && short}
    {!some ? <Nothing what={what} report={report} state={state} never={never} nothing={nothing} titled={titled} /> : <>
      {children(report)}
      {(below || insight || note || (compare && view.compare)) && <footer className="an-foot">
        {insight && <p className="an-insight">{insight.text}</p>}
        {below && short}
        {compare && view.compare && <p>{comparison(report, today)}</p>}
        {note && <p>{note}</p>}
      </footer>}
    </>}
  </div>
}

