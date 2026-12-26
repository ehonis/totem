import React, { useEffect, useState } from 'react'
import { ArrowsRightLeftIcon, ChevronLeftIcon, ChevronRightIcon, Hi } from '../icons'
import { UNITS, canGoForward, checkDates, rangeLabel, rangeOf, spanLabel, step, toToday, unitName, withUnit } from './range'
import { useAnalytics } from './useReport'

/** The page's one date control: every section shows the days chosen here. */
export function DateControl() {
  const { view, today, setView } = useAnalytics()
  const range = rangeOf(view, today)
  const label = rangeLabel(view, today)
  const forward = canGoForward(view, today)
  return <div className="an-dates" role="group" aria-label="Dates">
    <div className="an-steps">
      <button className="icon-btn small" aria-label={`Previous ${unitName[view.unit]}`} title={`Previous ${unitName[view.unit]}`} onClick={() => setView(step(view, -1, today))}><Hi icon={ChevronLeftIcon} size={16} /></button>
      <button className="icon-btn small" aria-label={`Next ${unitName[view.unit]}`} title={`Next ${unitName[view.unit]}`} disabled={!forward} onClick={() => setView(step(view, 1, today))}><Hi icon={ChevronRightIcon} size={16} /></button>
      <strong aria-live="polite" title={spanLabel(range, today)}>{label}</strong>
      {forward && <button className="btn compact" aria-label="Back to today" title="Back to today" onClick={() => setView(toToday(view, today))}>Today</button>}
    </div>
    <div className="an-lengths">
      <div className="cal-viewswitch" role="group" aria-label="Length of time">{UNITS.map(({ id, label: name }) =>
        <button key={id} className={`seg${view.unit === id ? ' active' : ''}`} aria-pressed={view.unit === id} onClick={() => setView(withUnit(view, id, today))}>{name}</button>)}</div>
      <button className={`btn compact an-compare${view.compare ? ' on' : ''}`} aria-pressed={view.compare} title="Show how each figure moved from the days before" onClick={() => setView({ ...view, compare: !view.compare })}>
        <Hi icon={ArrowsRightLeftIcon} size={14} />Compare</button>
    </div>
    {view.unit === 'custom' && <CustomDates key={`${range.from} ${range.to}`} />}
  </div>
}

/** Two days to choose. The page keeps the last good pair while one is being typed. */
function CustomDates() {
  const { view, today, setView } = useAnalytics()
  const range = rangeOf(view, today)
  const [from, setFrom] = useState(range.from)
  const [to, setTo] = useState(range.to)
  const problem = checkDates(from, to, today)
  const changed = from !== range.from || to !== range.to
  const [said, say] = useState(false)
  // Typing a year goes through years that are no use: say what is wrong once it stops.
  useEffect(() => {
    say(false)
    if (!problem) return
    const timer = setTimeout(() => say(true), 700)
    return () => clearTimeout(timer)
  }, [problem, from, to])
  const show = () => { if (!problem) setView({ ...view, unit: 'custom', from, on: to }) }
  return <form className="an-custom" onSubmit={(e) => { e.preventDefault(); if (problem) say(true); else show() }}>
    <label>From <input type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} aria-invalid={said && !!problem} /></label>
    <label>To <input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} aria-invalid={said && !!problem} /></label>
    <button className="btn compact" disabled={!changed || !!problem}>Show these days</button>
    {said && problem && <span className="an-problem" role="alert">{problem}</span>}
  </form>
}
