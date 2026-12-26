import React from 'react'
import CliproxyView from '../../cliproxy/CliproxyView'
import { DayChart, Spark } from '../Charts'
import { changes, Figures, Panel, Rows } from '../parts'
import { amount, lineOf, rowsOf, type Line, type Report } from '../report'
import { useAnalytics, useKept, useReport } from '../useReport'

/** The logins now, with their forecast and controls. It has a time range of its own. */
export function ProxyLive() {
  const { onAuthError, onNavigate } = useAnalytics()
  return <CliproxyView onAuthError={onAuthError} onNavigate={onNavigate} />
}

export function ProxyHistory() {
  const readings = useReport('proxy')
  // Months of readings take the bridge seconds to go through, and it answers one question at a
  // time: the quick one is asked first, and neither waits on the other's card.
  const limits = useReport('limits', { enabled: !!readings.report && !readings.stale || readings.failed })
  return <>
    <Panel state={readings} what="quota readings" never="Totem keeps each reading of a login’s limits from the day CLIProxy is connected." compare={false} lines={(r) => r.series.some((l) => l.values?.some((v) => v !== null)) ? [{ ...r.series[0], total: 1 }] : []}>
      {(report) => <Readings report={report} />}
    </Panel>
    <h2 className="an-part">Limits reached</h2>
    <Panel titled state={limits} what="limits" never="A limit counts from the first reading at 99% until it resets." nothing="No login reached a limit."
      lines={(r) => [...r.series, ...rowsOf(r, 'logins')]}>
      {(report) => <Limits report={report} />}
    </Panel>
  </>
}

function Readings({ report }: { report: Report }) {
  const [selected, select] = useKept<string | null>('proxy selected', null)
  const lines = report.series.filter((l) => l.values?.some((v) => v !== null)).sort((a, b) => String(a.providerName).localeCompare(b.providerName) || String(a.name).localeCompare(b.name) || a.windowLabel.localeCompare(b.windowLabel))
  const one = lines.find((l) => l.id === selected) ?? [...lines].sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0]
  const providers = [...new Set(lines.map((l) => l.providerName as string))]
  const full = (l: Line) => l.values!.filter((v) => v !== null && v >= 99.5).length
  return <>
    {report.range.days > 1 && <DayChart report={report} title={`${one.providerName} ${one.name}, ${String(one.windowLabel).toLowerCase()}`} note="The highest reading each day." kind="columns" lines={[one]} unit="percent" most={100} none="No reading" />}
    <div className={providers.length > 1 ? 'an-two' : undefined}>{providers.map((provider) => <Rows key={provider} title={provider} first={12} head={['Highest', 'Days at 100%']} selected={one.id} onSelect={(id) => select(id)}
      rows={lines.filter((l) => l.providerName === provider).map((l) => ({
        id: l.id, label: l.name, note: l.windowLabel, mini: <Spark report={report} line={l} most={100} full={99.5} />,
        cells: [amount(l.total, 'percent'), amount(full(l))],
      }))} />)}</div>
  </>
}

function Limits({ report }: { report: Report }) {
  const hits = new Map(rowsOf(report, 'hits').map((l) => [l.id, l]))
  const logins = rowsOf(report, 'logins')
  const moved = changes(report, logins)
  const blocked = report.series.filter((l) => l.provider)
  return <>
    <Figures report={report} items={[
      { label: 'Limits reached', line: lineOf(report, 'hits') },
      ...blocked.map((l) => ({ label: l.logins > 1 ? `Every ${String(l.label).replace(/ fully blocked$/, '')} login blocked` : String(l.label).replace(/ fully/, ''), line: l })),
    ]} />
    <Rows title="By login" first={12} head={['Limits', 'Blocked', ...moved.head]} rows={logins.filter((l) => l.total || hits.get(l.id)?.total).map((l) => ({
      id: l.id, label: l.label, note: l.providerName, mini: <Spark report={report} line={l} most={24} />,
      cells: [amount(hits.get(l.id)?.total ?? null), amount(l.total, 'hours'), ...moved.cell(l)],
    }))} />
  </>
}
