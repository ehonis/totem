import React from 'react'
import { DayChart } from '../Charts'
import { changes, Choice, Figures, Rows } from '../parts'
import { addUp, amount, inDays, inHours, largest, lineOf, REST_HUE, rowsOf, type Line, type Report } from '../report'
import { useAnalytics, useHues, useKept, useReport, useTurn } from '../useReport'
import { ModelGrid } from './ModelGrid'
import { Part } from './Part'

export function Agents() {
  const { today } = useAnalytics()
  const cost = useReport('cost')
  const time = useReport('agent-time')
  const models = useReport('models')
  // Months of readings take the bridge seconds to go through, and it answers one question at a time.
  const limits = useReport('limits', { enabled: useTurn(cost, time, models) })
  const unpriced = cost.report ? lineOf(cost.report, 'unpriced').total : 0
  return <>
    {/* No price is not a price of nothing, so days with only unpriced replies have no cost to draw. */}
    <Part title="Chat cost at API prices" room="split" state={cost} what="priced replies" never="A reply is counted once its account reports a price, as Claude and OpenCode do."
      lines={(r) => [lineOf(r, 'cost')]} nothing={unpriced ? `${unpriced === 1 ? 'The one reply' : `None of the ${amount(unpriced)} replies`} ${inDays(cost.report!.range, today)} has ${unpriced === 1 ? 'no' : 'a'} price.` : undefined}>
      {(report) => <Cost report={report} />}
    </Part>
    <Part title="How long agents worked" room="split" state={time} what="agent time" never="Totem times each reply and background job from the first one it runs.">
      {(report) => <Time report={report} />}
    </Part>
    <Part title="Which model gets which work" room="table" state={models} what="replies" never="Replies are counted here by project and model as agents answer.">
      {(report) => <Models report={report} />}
    </Part>
    <Part title="Time lost to limits" room="chart" state={limits} what="limits reached" never="Totem keeps each reading of a login’s limits from the day CLIProxy is connected." nothing="No login reached a limit."
      lines={(r) => [...r.series, ...rowsOf(r, 'logins')]}>
      {(report) => <Limits report={report} />}
    </Part>
  </>
}

function Cost({ report }: { report: Report }) {
  const [by, setBy] = useKept<'projects' | 'models'>('cost by', 'projects')
  const lines = rowsOf(report, by).filter((l) => l.total)
  const shown = largest(lines, 6, by === 'projects' ? 'other projects' : 'other models')
  const hues = useHues(`cost ${by}`, shown.map((l) => l.id).filter((id) => id !== 'rest'))
  const [total, priced, unpriced] = ['cost', 'priced', 'unpriced'].map((id) => lineOf(report, id))
  const moved = changes(report, lines)
  const each = (of: number | null, among: number | null) => of !== null && among ? of / among : null
  return <>
    <Figures report={report} items={[
      { label: 'At API prices', line: total },
      { label: 'Replies with a price', line: priced, value: `${amount(priced.total)} of ${amount((priced.total ?? 0) + (unpriced.total ?? 0))}` },
      { label: 'Each priced reply', line: { id: 'each', label: 'Each', unit: 'usd', total: each(total.total, priced.total), previousTotal: each(total.previousTotal, priced.previousTotal) } },
    ]} />
    <div className="an-two wide-first">
      {report.range.days > 1 && <DayChart report={report} title="Cost by day" lines={shown} hues={hues} height={236} keyed={false} />}
      <Rows title={by === 'projects' ? 'Projects' : 'Models'} first={5} head={['Cost', ...moved.head]}
        actions={<Choice name="Cost by" value={by} onChange={setBy} options={[['projects', 'Project'], ['models', 'Model']]} />}
        rows={lines.map((l) => ({ id: l.id, label: l.label, color: hues.get(l.id) ?? REST_HUE, cells: [amount(l.total, 'usd'), ...moved.cell(l)] }))} />
    </div>
  </>
}

const PARTS = ['chats', 'jobs', 'voice']

function Time({ report }: { report: Report }) {
  const [by, setBy] = useKept<'projects' | 'jobs'>('time by', 'projects')
  const { today } = useAnalytics()
  const hues = useHues('agent time', PARTS)
  const parts = PARTS.map((id) => inHours(lineOf(report, id)))
  const lines = rowsOf(report, by).filter((l) => l.total).map(inHours)
  const moved = changes(report, lines)
  return <>
    <Figures report={report} items={[
      { label: 'In all', line: addUp('all', 'In all', 'hours', parts) },
      { label: 'Chats', line: parts[0] },
      { label: 'Background jobs', line: parts[1] },
      { label: 'Voice', line: parts[2] },
    ]} />
    <div className="an-two wide-first">
      {report.range.days > 1 && <DayChart report={report} title="Hours by day" lines={parts} hues={hues} height={210} />}
      <Rows title={by === 'projects' ? 'In chats' : 'In the background'} first={4} head={['Time', ...moved.head]} empty={`${by === 'projects' ? 'No chat has a time' : 'No job ran'} ${inDays(report.range, today)}.`}
        actions={<Choice name="Time by" value={by} onChange={setBy} options={[['projects', 'Project'], ['jobs', 'Job']]} />}
        rows={lines.map((l) => ({ id: l.id, label: l.label, bar: (l.total ?? 0) / lines[0].total!, cells: [amount(l.total, 'hours'), ...moved.cell(l)] }))} />
    </div>
  </>
}

function Models({ report }: { report: Report }) {
  const named = rowsOf(report, 'models').filter((l) => l.id !== 'unknown')
  const unnamed = lineOf(report, 'unnamed')
  return <>
    <Figures report={report} items={[
      { label: 'Replies', line: lineOf(report, 'replies') },
      { label: 'Models used', line: unnamed, value: amount(named.filter((l) => l.total).length), note: ' ' },
      { label: 'With no model recorded', line: unnamed },
    ]} />
    <ModelGrid report={report} />
  </>
}

function Limits({ report }: { report: Report }) {
  const { proxy, onNavigate } = useAnalytics()
  const blocked = report.series.filter((l) => l.provider).map((l): Line => ({ ...l, label: l.label.replace(/ fully blocked$/, '') }))
  const hues = useHues('blocked', blocked.map((l) => l.id))
  return <>
    <Figures report={report} items={[
      { label: 'Limits reached', line: lineOf(report, 'hits') },
      ...blocked.map((l) => ({ label: `${l.label} blocked`, line: l })),
    ]} />
    {report.range.days > 1 && <DayChart report={report} title="Hours with no login left, by day" lines={blocked} hues={hues} unit="hours" height={180}
      actions={proxy && <button className="btn compact" onClick={() => onNavigate({ tab: 'analytics', sub: 'cliproxy' })}>By login</button>} />}
  </>
}
