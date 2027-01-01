import { DayChart } from '../Charts'
import { Change, Choice, Figures, Panel, Rows } from '../parts'
import type { Report } from '../report'
import { usageView } from '../t3'
import { useAnalytics, useHues, useKept, useReport } from '../useReport'

export function T3Usage() {
  const state = useReport('t3-code')
  return <Panel state={state} what="T3 Code usage" never="List your T3 Code computers in data/t3-usage.json on the server. See docs/analytics.md for setup." nothing="T3 Code reported no usage.">
    {report => <Body report={report} />}
  </Panel>
}

function Body({ report }: { report: Report }) {
  const { today, setView, view } = useAnalytics()
  const [by, setBy] = useKept<'models' | 'days'>('t3 breakdown', 'models')
  const [measure, setMeasure] = useKept<'cost' | 'tokens'>('t3 metric', 'cost')
  const usage = usageView(report, today)
  const hues = useHues('t3 providers', usage.lines.map(l => l.id))
  const multiple = report.range.days > 1
  const openDay = (day: string | null) => { if (day) setView({ unit: 'day', on: day === today ? null : day, from: null, compare: view.compare }) }
  return <div className="an-t3">
    {usage.warning && <p className="an-warn">{usage.warning}</p>}
    <div className={multiple ? 'an-t3-top' : ''}>
      <div>
        <div className="an-t3-estimate"><strong>{usage.estimate}</strong>{usage.estimate !== 'Unpriced' && <Change line={usage.cost} report={report} />}</div>
        <p className="an-quiet">{usage.headline}</p>
        <div className="an-t3-providers">{usage.details.map(p => <div key={p.id}>
          <div><i style={{ background: hues.get(p.id) }} />{p.label}<b>{p.value}</b></div>
          <p className="an-quiet">{[p.sessions, p.note].filter(Boolean).join(' · ')}</p>
        </div>)}</div>
      </div>
      {multiple && <DayChart report={report} title={measure === 'cost' ? 'Daily cost' : 'Daily tokens'} kind="lines" height={250} keyed={false}
        lines={measure === 'cost' ? usage.lines : usage.volume} hues={hues} none="Unpriced"
        actions={<Choice name="Daily measure" value={measure} onChange={setMeasure} options={[['cost', 'Cost'], ['tokens', 'Tokens']]} />} />}
    </div>
    <Figures report={report} items={[...usage.figures, usage.savings]} />
    <div className="an-two">
      <Split title="Cost by type" parts={usage.types} />
      <Split title="Cost by speed" parts={usage.speed} note={usage.premium} />
    </div>
    <Rows title="Breakdown" head={['Cost', 'Share', 'Tokens']} onSelect={by === 'days' && multiple ? openDay : undefined}
      actions={<Choice name="Breakdown by" value={by} onChange={setBy} options={[['models', 'Model'], ['days', 'Day']]} />}
      rows={usage.breakdown(by).map(r => ({
        id: r.id, label: r.label, color: r.provider ? hues.get(r.provider) : undefined,
        bar: r.bar, cells: [r.value, r.share, <span title={r.tokens.toLocaleString('en-US')}>{r.volume}</span>],
      }))} />
  </div>
}

function Split({ title, parts, note }: { title: string; parts: ReturnType<typeof usageView>['types']; note?: string }) {
  if (!parts.length) return null
  const total = parts.reduce((sum, p) => sum + p.weight, 0)
  return <section className="an-t3-split">
    <div className="an-title"><h2>{title}</h2><span className="an-quiet">{note}</span></div>
    <div aria-hidden="true">{parts.map((p, i) => <i key={p.id} style={{ flex: p.weight / total, opacity: 1 - i * .16 }} />)}</div>
    <ul>{parts.map((p, i) => <li key={p.id}><i style={{ opacity: 1 - i * .16 }} />{p.label} <b>{p.value}</b></li>)}</ul>
  </section>
}
