import React from 'react'
import { DayChart, HourChart } from '../Charts'
import { duration, percent, rankTools, rate, sources, type Stats } from '../insights'
import { Choice, changes, Figures, Panel, Rows } from '../parts'
import { amount, lineOf, rowsOf, type Line, type Report } from '../report'
import { useKept, useReport } from '../useReport'

type Scope = 'interactive' | 'automation' | 'all'
type Sort = 'calls' | 'errors' | 'rate' | 'time'

/** A row as the shared ranking reads it (insights.ts, which the iPhone app has too). */
const stats = (t: Line): Stats & { line: Line } => ({
  name: t.label, calls: t.total ?? 0, errors: t.errors ?? 0, elapsed: t.averageMs ?? 0, timed: t.averageMs == null ? 0 : 1,
  daily: [], failed: [], hours: t.hours ?? [], sources: t.sources ?? {}, line: t,
})

export function Tools() {
  const [scope, setScope] = useKept<Scope>('tools scope', 'interactive')
  const state = useReport('tools', { params: `&scope=${scope}` })
  return <>
    <div className="an-bar"><Choice name="Which calls" value={scope} onChange={setScope} options={[['interactive', 'Asked for'], ['automation', 'Background checks'], ['all', 'All calls']]} /></div>
    <Panel state={state} what="tool calls" lines={(r) => [lineOf(r, 'calls')]} never="They appear here once a chat, a job or a connected app uses one of Totem’s tools."
      nothing={(state.report && lineOf(state.report, 'automatic').total) ? 'Only background checks ran. Choose All calls to include them.' : undefined}>
      {(report) => <Ranking report={report} />}
    </Panel>
  </>
}

function Ranking({ report }: { report: Report }) {
  const [query, setQuery] = useKept('tools query', '')
  const [sort, setSort] = useKept<Sort>('tools sort', 'calls')
  const [selected, select] = useKept<string | null>('tools selected', null)
  const calls = lineOf(report, 'calls')
  const errors = lineOf(report, 'errors')
  const tools = rowsOf(report, 'tools').map(stats)
  const moved = changes(report, tools.map((t) => t.line))
  const { filtered, measure, largest } = rankTools(tools, query, sort)
  const tool = tools.find((t) => t.name === selected)
  const share = calls.total ? (errors.total ?? 0) / calls.total : 0
  const ok: Line = { ...calls, id: 'ok', label: 'Worked', values: calls.values!.map((v, i) => v === null ? null : v - (errors.values![i] ?? 0)) }
  const lines = tool ? [tool.line] : [ok, { ...errors, label: 'Failed' }]
  const hours = tool ? tool.hours : tools.reduce((sum, t) => sum.map((n, i) => n + (t.hours[i] ?? 0)), Array(24).fill(0) as number[])
  const from = tool ? tool.sources : tools.reduce((all, t) => { for (const [k, n] of Object.entries(t.sources)) all[k] = (all[k] ?? 0) + n; return all }, {} as Record<string, number>)
  const total = tool ? tool.calls : calls.total ?? 0
  const all = tool && <button className="btn compact" onClick={() => select(null)}>All tools</button>
  return <>
    <Figures report={report} items={[
      { label: 'Calls', line: calls },
      { label: 'Failed', line: errors },
      { label: 'Share that failed', line: errors, value: percent(share), note: ' ' },
      { label: 'Average time', line: lineOf(report, 'averageMs') },
      { label: 'Tools used', line: calls, value: amount(tools.filter((t) => t.calls).length), note: ' ' },
    ]} />
    {report.range.days > 1 && <DayChart report={report} title={tool ? tool.name : 'Calls'} lines={lines} hues={HUES} unit="calls" actions={all}
      note={tool && `${amount(tool.calls)} calls, ${percent(tool.calls / (calls.total || 1))} of all. ${percent(rate(tool))} failed${tool.timed ? `, ${duration(tool)} on average` : ''}.`} />}
    <div className="an-two wide-first">
      <Rows title="Tools" first={12} selected={tool?.name ?? null} onSelect={select} empty="No tool has that in its name."
        actions={<><input type="search" aria-label="Filter tools" placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select aria-label="Rank tools by" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="calls">Most calls</option><option value="errors">Most failures</option><option value="rate">Highest share failed</option><option value="time">Slowest</option>
          </select></>}
        head={['Calls', ...moved.head, sort === 'rate' ? 'Failed %' : 'Failed', 'Average']}
        rows={filtered.map((t) => ({
          id: t.name, label: t.name, code: true, bar: largest ? measure(t) / largest : 0,
          cells: [amount(t.calls), ...moved.cell((t as typeof tools[number]).line), sort === 'rate' ? percent(rate(t)) : amount(t.errors), duration(t)],
        }))} />
      <div>
        <HourChart title={tool && report.range.days === 1 ? `${tool.name} by time of day` : 'Time of day'} hours={hours} unit="calls" />
        <Rows title="Called from" head={['Calls']} rows={Object.entries(from).sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ id, label: sources[id] || id, bar: total ? n / total : 0, cells: [amount(n)] }))} />
      </div>
    </div>
  </>
}

const HUES = new Map([['ok', 'var(--accent)'], ['errors', 'var(--red)']])
