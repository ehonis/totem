import React from 'react'
import { DayChart } from '../Charts'
import { EyeIcon, Hi } from '../../icons'
import { useHideBalances } from '../../finance/privacy'
import { changes, Figures, Panel, Rows } from '../parts'
import { monthLabel } from '../range'
import { amount, lineOf, rowsOf, type Report } from '../report'
import { useAnalytics, useKept, useReport } from '../useReport'
import { namesMissing, shortMonths, type Month } from './grids'

/** While Money's balances are hidden nothing here is asked for or drawn: shares and changes give amounts away too. */
export function Spending() {
  const [hidden, hide] = useHideBalances()
  if (!hidden) return <Shown />
  return <div className="an-state"><h2>Balances are hidden</h2><p>Spending is hidden along with them, here and in Money.</p>
    <button className="btn" onClick={() => hide(false)}><Hi icon={EyeIcon} size={15} />Show balances</button></div>
}

function Shown() {
  const state = useReport('spending')
  return <Panel state={state} below what="spending" never="Connect an account under Settings → Connections → Accounts → Money.">
    {(report) => <Body report={report} />}
  </Panel>
}

function Body({ report }: { report: Report }) {
  const { today } = useAnalytics()
  const [selected, select] = useKept<string | null>('spending selected', null)
  const spending = lineOf(report, 'spending')
  const categories = rowsOf(report, 'categories').filter((l) => l.total)
  const one = categories.find((l) => l.id === selected)
  const moved = changes(report, categories)
  const months = (report.breakdowns.months ?? []) as Month[]
  const most = Math.max(1, ...months.map((m) => m.spending ?? 0))
  const short = shortMonths(report, today)
  return <>
    <Figures report={report} items={[{ label: 'Spending', line: spending }, { label: 'Money in', line: lineOf(report, 'income') }]} />
    <div className="an-two wide-first">
      {report.range.days > 1 && <DayChart report={report} title={one ? one.label : 'Spending by day'} lines={[one ?? spending]} height={270}
        actions={one && <button className="btn compact" onClick={() => select(null)}>All spending</button>} />}
      <Rows title="Categories" first={6} head={['Spent', ...moved.head]} empty="Nothing was spent." {...(report.range.days > 1 ? { selected: one?.id ?? null, onSelect: select } : {})}
        rows={categories.map((l) => ({ id: l.id, label: l.label, bar: (l.total ?? 0) / categories[0].total!, cells: [amount(l.total, 'usd'), ...moved.cell(l)] }))} />
    </div>
    {months.length > 1 && <Rows title="Months" first={6} head={['Spent']} rows={months.map((m) => ({
      id: m.month, label: monthLabel(m.month, today), bar: (m.spending ?? 0) / most,
      note: m.missing.length ? `Short: days missing from ${namesMissing(report, m)}` : m.complete ? undefined : 'Part of the month', cells: [amount(m.spending, 'usd')],
    }))} />}
    {short.length > 0 && <p className="an-partly">{short.join(' ')}</p>}
  </>
}
