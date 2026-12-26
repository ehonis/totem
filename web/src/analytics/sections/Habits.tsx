import React from 'react'
import { Change, Choice, changes, Figures, Panel, Rows } from '../parts'
import { DayChart, Spark } from '../Charts'
import { amount, habitName, lineOf, rowsOf, type Line, type Report } from '../report'
import { useAnalytics, useKept, useReport } from '../useReport'

const kept = ({ done, days }: { done: number; days: number }) => days ? (done / days) * 100 : null

export function Habits() {
  const { onNavigate } = useAnalytics()
  const state = useReport('habits')
  return <Panel state={state} what="habits" never={<>A habit counts from the first day you log it. <button className="link-btn inline" onClick={() => onNavigate({ tab: 'productivity', app: 'habits' })}>Open Habits</button></>}
    nothing="No habit was logged." lines={(r) => [lineOf(r, 'done'), ...rowsOf(r, 'metrics')]}>
    {(report) => <Body report={report} />}
  </Panel>
}

function Body({ report }: { report: Report }) {
  const [measure, setMeasure] = useKept<'done' | 'rate'>('habits measure', 'done')
  const [selected, select] = useKept<string | null>('habits selected', null)
  const done = lineOf(report, 'done')
  const rate = lineOf(report, 'rate')
  const habits = rowsOf(report, 'habits')
  const metrics = rowsOf(report, 'metrics')
  const one = habits.find((h) => h.id === selected)
  const name = (h: Line) => habitName(h, habits)
  const daily = habits.filter((h) => h.cadence === 'daily')
  const other = habits.filter((h) => h.cadence !== 'daily')
  const row = (h: Line) => {
    const all = h.weekday ? kept({ done: h.weekday.done + h.weekend.done, days: h.weekday.days + h.weekend.days }) : null
    return { id: h.id, label: name(h), color: h.color, note: h.archived ? 'Archived' : undefined, mini: <Spark report={report} line={h} color={h.color} most={h.target > 0 && h.cadence === 'daily' ? h.target : undefined} />, all, h }
  }
  const moved = changes(report, habits)
  // Kept is a share of whole days, which one still running is not.
  const shares = daily.some((h) => h.weekday.days + h.weekend.days)
  return <>
    <Figures report={report} items={[
      { label: 'Daily habits kept', line: rate },
      { label: 'Habits done', line: done },
      { label: 'Habits logged', line: done, value: amount(habits.filter((h) => h.total).length), note: `of ${habits.length}` },
    ]} />
    {report.range.days > 1 && (one
      ? <DayChart report={report} title={name(one)} lines={[one]} hues={new Map([[one.id, one.color || 'var(--accent)']])} actions={<button className="btn compact" onClick={() => select(null)}>All habits</button>} />
      : <DayChart report={report} title="By day" lines={[measure === 'done' ? done : rate]} most={measure === 'rate' ? 100 : undefined}
          none={(today) => measure === 'rate' && today ? 'Not over yet' : 'None due'}
          actions={<Choice name="Show" value={measure} onChange={setMeasure} options={[['done', 'Habits done'], ['rate', 'Daily habits kept']]} />} />)}
    {daily.length > 0 && <Rows title="Daily habits" selected={selected} onSelect={select} first={12} head={[...(shares ? ['Kept', 'Weekdays', 'Weekends'] : []), 'Done', ...moved.head]}
      rows={daily.map(row).map(({ h, all, ...r }) => ({ ...r, cells: [...(shares ? [amount(all, 'percent'), amount(kept(h.weekday), 'percent'), amount(kept(h.weekend), 'percent')] : []), amount(h.total), ...moved.cell(h)] }))} />}
    {other.length > 0 && <Rows title="Weekly and monthly habits" selected={selected} onSelect={select} head={['Done', ...moved.head]}
      rows={other.map(row).map(({ h, all: _, ...r }) => ({ ...r, cells: [amount(h.total), ...moved.cell(h)] }))} />}
    {metrics.length > 0 && report.range.days > 1 && <div className="an-two">
      {metrics.map((m) => <DayChart key={m.id} report={report} kind="lines" title={m.label} lines={[m]} hues={new Map([[m.id, m.color || 'var(--accent)']])} height={150} none="No reading"
        note={<>{amount(m.total)}{m.unit ? ` ${m.unit}` : ''} on average{changeNote(m, report)}</>} />)}
    </div>}
  </>
}

const changeNote = (line: Line, report: Report) => line.previousTotal === null ? null : <>, <Change line={line} report={report} /></>
