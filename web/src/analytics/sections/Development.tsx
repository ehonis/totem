import React from 'react'
import { DayChart, Spark } from '../Charts'
import { Choice, changes, Failed, Figures, Panel, Refused, Rows, Waiting } from '../parts'
import { longDayLabel } from '../range'
import { addUp, amount, largest, lineOf, refusal, rowsOf, type Line, type Report } from '../report'
import { useAnalytics, useHues, useKept, useReport } from '../useReport'

interface Item { kind: 'pull' | 'task'; day: string; title: string; repo: string; number: number; url: string }

export function Development() {
  const state = useReport('development')
  // Hidden repositories are left out of the total, so a total of 0 is not always a quiet day.
  const hidden = !!state.report && rowsOf(state.report, 'repos').some((r) => r.hidden && r.total)
  return <Panel state={state} what="merged pull requests" nothing={hidden ? ONLY_HIDDEN : undefined} never="They come from GitHub, through the login the Dev page uses." lines={(r) => [lineOf(r, 'merged')]}>
    {(report) => <Body report={report} stale={state.stale} />}
  </Panel>
}

const ONLY_HIDDEN = 'Only repositories hidden on the Dev page had one.'

function Body({ report, stale }: { report: Report; stale: boolean }) {
  const { today, onNavigate } = useAnalytics()
  const [by, setBy] = useKept<'repos' | 'groups'>('dev by', 'repos')
  const [day, pick] = useKept<string | null>('dev day', null)
  const repos = rowsOf(report, 'repos')
  const counted = repos.filter((r) => !r.hidden)
  const named = (report.breakdowns.groups ?? []) as { name: string; repos: string[] }[]
  const groups: Line[] = named.map((g) => addUp(g.name, g.name, 'pull requests', counted.filter((r) => g.repos.includes(r.id)))).filter((g) => g.total)
  const loose = counted.filter((r) => !named.some((g) => g.repos.includes(r.id)))
  if (loose.length) groups.push(addUp('ungrouped', 'In no group', 'pull requests', loose))
  const grouped = by === 'groups' && named.length > 0
  const lines = (grouped ? groups : counted).slice().sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
  const shown = largest(lines, 6, grouped ? 'other groups' : 'other repositories')
  const hues = useHues(grouped ? 'groups' : 'repos', shown.map((l) => l.id).filter((id) => id !== 'rest'))
  const merged = lineOf(report, 'merged')
  const most = merged.values!.reduce<number>((at, v, i, all) => (v ?? 0) > (all[at] ?? 0) ? i : at, 0)
  const moved = changes(report, lines)
  const only = report.range.days === 1 ? report.range.to : null
  const open = only ?? (day && report.dates.includes(day) ? day : null)
  // Two repositories can share a name; the owner is worth its room only then.
  const called = (id: string) => { const name = id.split('/').pop()!; return repos.some((o) => o.id !== id && o.id.split('/').pop() === name) ? id : name }
  const short = (r: Line) => grouped ? r.label : called(r.id)
  return <>
    <Figures report={report} items={[
      { label: 'Merged', line: merged },
      { label: 'Repositories', line: merged, value: amount(counted.filter((r) => r.total).length), note: ' ' },
      ...(only ? [] : [{ label: 'Busiest day', line: merged, value: amount(merged.values![most]), note: longDayLabel(report.dates[most], today) }]),
    ]} />
    {!only && <DayChart report={report} title="Merged by day" unit="pull requests" lines={shown.map((l) => ({ ...l, label: l.id === 'rest' ? l.label : short(l) }))} hues={hues}
      picked={day} onPick={(d) => pick(d === day ? null : d)}
      actions={named.length > 0 && <Choice name="Split by" value={by} onChange={setBy} options={[['repos', 'Repositories'], ['groups', 'Groups']]} />} />}
    {open && !stale && <Merged day={open} called={called} hidden={repos.some((r) => r.hidden && r.values?.[report.dates.indexOf(open)])} close={only ? undefined : () => pick(null)} />}
    <Rows title={grouped ? 'Groups' : 'Repositories'} first={10} head={['Merged', ...moved.head]}
      actions={<button className="btn compact" onClick={() => onNavigate('dev')}>Choose repositories</button>}
      rows={[...lines, ...(grouped ? [] : repos.filter((r) => r.hidden))].map((l) => ({
        id: l.id, label: short(l), color: hues.get(l.id), note: l.hidden ? 'Hidden on the Dev page' : undefined,
        mini: <Spark report={report} line={l} color={hues.get(l.id)} />,
        cells: [amount(l.total), ...moved.cell(l)],
      }))} />
  </>
}

/** What was merged on one day. */
function Merged({ day, called, hidden, close }: { day: string; called: (repo: string) => string; hidden: boolean; close?: () => void }) {
  const { today } = useAnalytics()
  const state = useReport('shipped', { range: { from: day, to: day }, compare: false })
  const { report, loading, failed, retry } = state
  const items = report && report.range.to === day ? (report.breakdowns.items as Item[] ?? []).filter((i) => i.kind === 'pull') : null
  return <section className="an-merged" aria-label={`Merged on ${longDayLabel(day, today)}`} aria-busy={loading}>
    <div className="an-title"><h2>Merged on {longDayLabel(day, today)}</h2>{close && <button className="btn compact" onClick={close}>Close</button>}</div>
    {failed ? <Failed what="The list" retry={retry} /> : !items ? <Waiting small what="the list" />
      : lineOf(report!, 'merged').total === null ? refusal(report!) ? <Refused report={report!} state={state} /> : <p className="an-quiet">This day was not recorded.</p>
      : !items.length ? <p className="an-quiet">{hidden ? ONLY_HIDDEN : 'Nothing was merged.'}</p>
        : <ul>{items.map((i) => <li key={i.url}><a href={i.url} target="_blank" rel="noreferrer">{i.title}</a><span>{called(i.repo)} #{i.number}</span></li>)}</ul>}
  </section>
}
