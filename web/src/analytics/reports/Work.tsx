import React, { useState } from 'react'
import { DayChart } from '../Charts'
import { Figures } from '../parts'
import { HOURS } from '../plot'
import { dayLabel, WEEKDAYS } from '../range'
import { amount, amountOf, inDays, lineOf, unanswered, type Report } from '../report'
import { GITHUB_DAYS, useAnalytics, useHues, useReport } from '../useReport'
import { busiest, type Weekday } from './grids'
import { HourGrid } from './HourGrid'
import { Part } from './Part'

export function Work() {
  const { range, view } = useAnalytics()
  const pattern = useReport('work-pattern')
  // GitHub allows few searches a minute, shared with the Dev page, so more than a month is only
  // read when he asks. With Compare off an answer that was compared does as well.
  const asks = range.days <= GITHUB_DAYS
  const shipped = useReport('shipped', { enabled: asks, either: !view.compare })
  const later = !asks && (!shipped.report || shipped.stale) && !shipped.loading && !shipped.failed
  const tasks = useReport('tasks')
  return <>
    <Part title="When you work with agents" room="grid" state={pattern} what="messages to agents" never="The messages you write in chats are counted here, by the hour.">
      {(report) => <Pattern report={report} />}
    </Part>
    <Part title="What shipped" room="list" state={shipped} what="finished work" never="Merged pull requests come from GitHub, through the login the Dev page uses, and finished tasks from Tasks."
      lines={(r) => unanswered(r) ? [{ ...r.series[0], total: 1 }] : [lineOf(r, 'merged'), lineOf(r, 'tasks')]}
      instead={later && <div className="an-state"><p>More than {GITHUB_DAYS} days take GitHub a while, so they are read only when you ask.</p><button className="btn" onClick={shipped.retry}>Read them</button></div>}>
      {(report) => <Shipped report={report} />}
    </Part>
    <Part title="Task pace" room="chart" state={tasks} what="tasks added or finished" never="Tasks are counted from the first one you add."
      lines={(r) => [lineOf(r, 'added'), lineOf(r, 'finished')]}>
      {(report) => <Pace report={report} />}
    </Part>
  </>
}

function Pattern({ report }: { report: Report }) {
  const { today } = useAnalytics()
  const rows = (report.breakdowns.heatmap ?? []) as Weekday[]
  const top = busiest(rows)
  const one = report.range.days === 1
  const shown = one ? rows.filter((r) => r.days) : rows
  return <>
    <Figures report={report} items={[
      { label: 'Your messages', line: lineOf(report, 'messages') },
      { label: 'Chats you wrote in', line: lineOf(report, 'chats') },
      { label: 'Busiest hour', line: lineOf(report, 'messages'), value: top ? `${one ? '' : `${WEEKDAYS[top.weekday].slice(0, 3)} `}${HOURS[top.hour]}` : '–', note: !top ? ' ' : one ? amountOf(top.average, 'messages') : `${amount(Number(top.average.toFixed(1)))} on average over ${top.days} ${WEEKDAYS[top.weekday]}${top.days === 1 ? '' : 's'}` },
    ]} />
    {shown.length ? <HourGrid title={one ? 'Messages by hour' : 'Messages by weekday and hour'} rows={shown} one={one} />
      : <p className="an-quiet">{report.range.to === today ? 'Its hours are added once today is over.' : 'Its hours were not recorded.'}</p>}
  </>
}

interface Item { kind: 'pull' | 'task'; day: string; title: string; repo?: string; number?: number; url?: string; id?: string }
const FIRST = 5

function Shipped({ report }: { report: Report }) {
  const { today, onNavigate } = useAnalytics()
  const [all, showAll] = useState(false)
  const items = (report.breakdowns.items ?? []) as Item[]
  const left = (report.breakdowns.itemsLeftOut ?? 0) as number
  const repos = [...new Set(items.flatMap((i) => i.repo ?? []))]
  // Two repositories can share a name; the owner is worth its room only then.
  const called = (repo: string) => { const name = repo.split('/').pop()!; return repos.some((o) => o !== repo && o.split('/').pop() === name) ? repo : name }
  return <>
    <Figures report={report} items={[
      { label: 'Pull requests merged', line: lineOf(report, 'merged') },
      { label: 'Opened to merged, typical', line: lineOf(report, 'hoursOpen') },
      { label: 'Tasks finished', line: lineOf(report, 'tasks') },
    ]} />
    <section className="an-merged" aria-label="Latest">
      <div className="an-title"><h2>Latest</h2><button className="btn compact" onClick={() => onNavigate({ tab: 'analytics', sub: 'dev' })}>By repository</button></div>
      {items.length ? <ul>{(all ? items : items.slice(0, FIRST)).map((i) => <li key={i.url ?? i.id}>
        {i.url ? <a href={i.url} target="_blank" rel="noreferrer" title={i.title}>{i.title}</a> : <b title={i.title}>{i.title}</b>}
        <span>{i.kind === 'pull' ? `${called(i.repo!)} #${i.number}` : 'Task'}{report.range.days > 1 && `, ${dayLabel(i.day, today)}`}</span>
      </li>)}</ul> : <p className="an-quiet">{unanswered(report) ? `No tasks were finished ${inDays(report.range, today)}.` : 'Nothing was finished.'}</p>}
      {items.length > FIRST && <button className="btn compact an-more" onClick={() => showAll(!all)}>{all ? 'Show fewer' : left ? `Show the latest ${items.length}` : `Show all ${items.length}`}</button>}
    </section>
  </>
}

const PACE = ['finished', 'added']

function Pace({ report }: { report: Report }) {
  const hues = useHues('tasks', PACE)
  const now = report.breakdowns.now as { open: number; overdue: number } | undefined
  return <>
    <Figures report={report} items={[
      { label: 'Finished', line: lineOf(report, 'finished') },
      { label: 'Added', line: lineOf(report, 'added') },
      { label: 'Time to finish, typical', line: lineOf(report, 'daysToFinish') },
      { label: 'Open now', line: lineOf(report, 'added'), value: amount(now?.open), note: now?.overdue ? `${amount(now.overdue)} past due` : ' ' },
    ]} />
    {report.range.days > 1 && <DayChart report={report} title="Finished and added by day" kind="lines" unit="tasks" height={180} hues={hues} lines={PACE.map((id) => lineOf(report, id))} />}
  </>
}
