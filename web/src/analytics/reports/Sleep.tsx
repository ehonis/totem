import React from 'react'
import { DayChart } from '../Charts'
import { Figures, Panel, Rows } from '../parts'
import { WEEKDAYS } from '../range'
import { amount, lineOf, type Report } from '../report'
import { useReport } from '../useReport'

export function Sleep() {
  const state = useReport('sleep')
  return <Panel state={state} below what="nights" never="Nights come from WHOOP, once it is connected in Settings → Connections." nothing="No night was recorded.">
    {(report) => <Body report={report} />}
  </Panel>
}

function Body({ report }: { report: Report }) {
  const asleep = lineOf(report, 'asleep')
  const weekdays = ((report.breakdowns.weekdays ?? []) as { weekday: number; nights: number; hours: number | null }[])
  const most = Math.max(1, ...weekdays.map((w) => w.hours ?? 0))
  return <>
    <Figures report={report} items={[
      { label: 'Asleep, a night', line: asleep },
      { label: 'Bedtime', line: lineOf(report, 'bedtime') },
      { label: 'Wake time', line: lineOf(report, 'wake') },
      { label: 'Sleep score', line: lineOf(report, 'score') },
      { label: 'Recovery', line: lineOf(report, 'recovery') },
    ]} />
    {report.range.days > 1 && <div className="an-two wide-first">
      <DayChart report={report} title="Time asleep" lines={[asleep]} height={270} />
      <Rows title="By weekday" head={['Asleep', 'Nights']} rows={weekdays.map((w) => ({
        id: String(w.weekday), label: WEEKDAYS[w.weekday], bar: (w.hours ?? 0) / most, cells: [amount(w.hours, 'hours'), amount(w.nights)],
      }))} />
    </div>}
  </>
}
