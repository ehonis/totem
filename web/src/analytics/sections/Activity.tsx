import React from 'react'
import { DayChart, HourChart, Spark } from '../Charts'
import { changes, Figures, Panel, Rows } from '../parts'
import { addUp, amount, lineOf, rowsOf, type Line, type Report } from '../report'
import { useHues, useKept, useReport } from '../useReport'

const ASKED = ['chats', 'phone', 'speaker', 'apps', 'drafts']
const BACKGROUND = ['agents', 'jobs']
const DONE = ['tasksDone', 'tasksAdded', 'habits', 'events', 'terminal']

export function Activity() {
  const state = useReport('activity')
  return <Panel state={state} what="activity" never="Requests, background jobs, finished tasks and habits appear here as they happen.">
    {(report) => <Body report={report} />}
  </Panel>
}

function Body({ report }: { report: Report }) {
  const [selected, select] = useKept<string | null>('activity selected', null)
  const asked = ASKED.map((id) => lineOf(report, id))
  const hues = useHues('activity', ASKED)
  const jobs = rowsOf(report, 'jobs')
  const known = [...report.series, ...jobs.map((j) => ({ ...j, id: `job ${j.id}` }))]
  const one = known.find((l) => l.id === selected)
  const shown = one ? [one] : asked.filter((l) => l.total)
  const moved = changes(report, known)
  const row = (line: Line, color?: string) => ({
    id: line.id, label: line.label, color, mini: <Spark report={report} line={line} color={color} />,
    cells: [amount(line.total, line.unit), ...moved.cell(line)],
  })
  const head = (what: string) => [what, ...moved.head]
  const clients = rowsOf(report, 'clients')
  const hours: number[] = report.breakdowns.hours ?? []
  return <>
    <Figures report={report} items={[
      { label: 'Requests', line: addUp('asked', 'Requests', 'requests', asked) },
      { label: 'Tasks finished', line: lineOf(report, 'tasksDone') },
      { label: 'Habits done', line: lineOf(report, 'habits') },
      { label: 'Background jobs', line: lineOf(report, 'jobs') },
    ]} />
    {report.range.days > 1 && <DayChart report={report} title={one ? one.label : 'Requests'} lines={shown.length ? shown : [asked[0]]} hues={one ? undefined : hues} unit={one ? one.unit : 'requests'}
      actions={one && <button className="btn compact" onClick={() => select(null)}>All requests</button>} />}
    <div className="an-two">
      <Rows title="Asked of Totem" head={head('Requests')} selected={selected} onSelect={select} rows={asked.map((l) => row(l, hues.get(l.id)))} />
      <Rows title="Done" head={head('Count')} selected={selected} onSelect={select} rows={DONE.map((id) => row(lineOf(report, id)))} />
      <Rows title="In the background" head={head('Count')} selected={selected} onSelect={select} first={7}
        rows={[...BACKGROUND.map((id) => row(lineOf(report, id))), ...jobs.map((j) => row({ ...j, id: `job ${j.id}` }))]} />
      <div>
        {hours.some(Boolean) && <HourChart title="Time of day" note="Chats, phone and speaker requests." hours={hours} unit="requests" />}
        {clients.length > 0 && <Rows title="Connected apps" head={head('Requests')} first={5} rows={clients.map((c) => ({ ...row(c), mini: undefined, bar: (c.total ?? 0) / (clients[0].total || 1) }))} />}
      </div>
    </div>
  </>
}
