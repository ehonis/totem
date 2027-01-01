import { usageView } from '../../../lib/analytics/t3'
import type { Report } from '../../../lib/analytics/report'
import { DayChart } from '../Chart'
import { Choice } from '../controls'
import { useAnalytics, useHues, useKept, useReport } from '../page'
import { Figures, Part, Quiet, Rows } from '../parts'

export function T3Usage() {
  const state = useReport('t3-code')
  return <Part title="T3 Code" guess={1540} day={1220} state={state} what="T3 Code usage" never="List your T3 Code computers in data/t3-usage.json on the server. See docs/analytics.md for setup." nothing="T3 Code reported no usage.">
    {report => <Body report={report} />}
  </Part>
}

function Body({ report }: { report: Report }) {
  const { today, setView, view } = useAnalytics()
  const [by, setBy] = useKept<'models' | 'days'>('t3 breakdown', 'models')
  const [measure, setMeasure] = useKept<'cost' | 'tokens'>('t3 metric', 'cost')
  const usage = usageView(report, today)
  const hues = useHues('t3 providers', usage.lines.map(l => l.id))
  const multiple = report.range.days > 1
  return <>
    <Quiet>{usage.headline}</Quiet>
    {!!usage.warning && <Quiet>{usage.warning}</Quiet>}
    <Figures items={[{ line: usage.cost, label: 'At API prices', value: usage.estimate }, ...usage.figures, usage.savings]} />
    {multiple && <DayChart report={report} title={measure === 'cost' ? 'Daily cost' : 'Daily tokens'} kind="lines"
      lines={measure === 'cost' ? usage.lines : usage.volume} hues={hues} none="Unpriced"
      actions={<Choice name="Daily measure" value={measure} onChange={setMeasure} options={[['cost', 'Cost'], ['tokens', 'Tokens']]} />} />}
    <Rows title="Providers" rows={usage.details.map(p => ({ ...p, color: hues.get(p.id), note: [p.sessions, p.note].filter(Boolean).join(' · ') }))} />
    {!!usage.types.length && <Rows title="Cost by type" rows={usage.types} />}
    {!!usage.speed.length && <Rows title="Cost by speed" rows={usage.speed} />}
    {!!usage.premium && <Quiet>{usage.premium}</Quiet>}
    <Rows title="Breakdown" actions={<Choice name="Breakdown by" value={by} onChange={setBy} options={[['models', 'Model'], ['days', 'Day']]} />}
      rows={usage.breakdown(by).map(r => ({
        id: r.id, label: r.label, value: r.value, note: [r.share, r.volume + ' tokens'].join(' · '), bar: r.bar, color: r.provider ? hues.get(r.provider) : undefined,
        onPress: by === 'days' && multiple ? () => setView({ unit: 'day', on: r.id === today ? null : r.id, from: null, compare: view.compare }) : undefined,
      }))} />
  </>
}
