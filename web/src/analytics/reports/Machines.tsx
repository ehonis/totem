import React from 'react'
import { DayChart, Spark } from '../Charts'
import { changes, Figures, Rows } from '../parts'
import { amount, inDays, largest, lineOf, REST_HUE, rowsOf, type Report } from '../report'
import { useAnalytics, useHues, useReport } from '../useReport'
import { Part } from './Part'

export function Machines() {
  const power = useReport('fleet-power')
  const connectors = useReport('connectors')
  return <>
    <Part title="Power the fleet used" room="split" state={power} what="power readings" never="Turn Fleet on in its tab, and each machine’s power is counted from its first reading.">
      {(report) => <Power report={report} />}
    </Part>
    <Part title="Connectors that failed" room="rows" state={connectors} what="connector calls or checks" never="Calls agents make to connected apps, and Totem’s own reads of them, are counted here as they happen.">
      {(report) => <Connectors report={report} />}
    </Part>
  </>
}

function Power({ report }: { report: Report }) {
  const machines = rowsOf(report, 'machines')
  const shown = largest(machines, 6, 'other machines')
  const hues = useHues('machines', shown.map((l) => l.id).filter((id) => id !== 'rest'))
  const moved = changes(report, machines)
  const rate = report.breakdowns.rate as { centsPerKwh: number; source: string; state: string | null } | undefined
  return <>
    <Figures report={report} items={[
      { label: 'Energy', line: lineOf(report, 'energy') },
      { label: 'Cost', line: lineOf(report, 'cost') },
      ...(rate ? [{ label: 'Price of a kWh', line: lineOf(report, 'cost'), value: `${amount(rate.centsPerKwh)}¢`, note: rate.source === 'custom' ? 'Set in Fleet' : rate.state ? `${rate.state} average` : 'US average' }] : []),
    ]} />
    <div className="an-two wide-first">
      {report.range.days > 1 && <DayChart report={report} title="Energy by day" lines={shown} hues={hues} height={236} keyed={false} none="No reading" />}
      <Rows title="Machines" first={5} head={['Energy', ...moved.head]}
        rows={machines.map((l) => ({ id: l.id, label: l.label, color: hues.get(l.id) ?? REST_HUE, cells: [amount(l.total, 'kWh'), ...moved.cell(l)] }))} />
    </div>
  </>
}

function Connectors({ report }: { report: Report }) {
  return <>
    <Figures report={report} items={[
      { label: 'Failed calls', line: lineOf(report, 'failedCalls') },
      { label: 'Calls', line: lineOf(report, 'calls') },
      { label: 'Failed checks', line: lineOf(report, 'failedChecks') },
      { label: 'Checks', line: lineOf(report, 'checks') },
    ]} />
    <div className="an-two">
      <Failures report={report} title="Calls by agents" failed="failedCalls" all="calls" />
      <Failures report={report} title="Checks by Totem" failed="failedChecks" all="checks" />
    </div>
  </>
}

/** What failed, of how many, and on which days. */
function Failures({ report, title, failed, all }: { report: Report; title: string; failed: string; all: string }) {
  const { today } = useAnalytics()
  const lines = rowsOf(report, failed).filter((l) => l.total)
  const of = new Map(rowsOf(report, all).map((l) => [l.id, l.total]))
  const moved = changes(report, lines)
  const when = inDays(report.range, today)
  return <Rows title={title} first={4} head={['Failed', ...moved.head]} empty={lineOf(report, failed).total === null ? `Not recorded ${when}.` : lineOf(report, all).total ? `None failed ${when}.` : `There were none ${when}.`}
    rows={lines.map((l) => ({
      id: l.id, label: l.label, mini: <Spark report={report} line={l} />,
      cells: [`${amount(l.total)} of ${amount(of.get(l.id))}`, ...moved.cell(l)],
    }))} />
}
