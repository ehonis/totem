// Health, Money and Machines.
import React from 'react'
import { monthLabel, WEEKDAYS } from '../../../lib/analytics/range'
import { amount, habitName, inDays, largest, lineOf, REST_HUE, rowsOf, type Line, type Report } from '../../../lib/analytics/report'
import { namesMissing, shortMonths, type Month } from '../../../lib/analytics/reports/grids'
import { EyeIcon } from '../../../lib/icons'
import { colors } from '../../../theme'
import { Btn } from '../../../ui/kit'
import { useHideBalances } from '../../finance/privacy'
import { DayChart, Spark } from '../Chart'
import { Choice } from '../controls'
import { useAnalytics, useHues, useKept, useReport } from '../page'
import { Figures, Note, Part, Quiet, Rows, st, type RowItem } from '../parts'
import { isOneDay, moveOf } from '../words'

export function Sleep() {
  const state = useReport('sleep')
  return <Part state={state} what="nights" guess={800} never="Nights come from WHOOP, once it is connected in Settings → Connections." nothing="No night was recorded.">
    {(report) => <SleepBody report={report} />}
  </Part>
}

function SleepBody({ report }: { report: Report }) {
  const asleep = lineOf(report, 'asleep')
  const weekdays = (report.breakdowns.weekdays ?? []) as { weekday: number; nights: number; hours: number | null }[]
  const most = Math.max(1, ...weekdays.map((w) => w.hours ?? 0))
  return <>
    <Figures items={[
      { label: 'Asleep, a night', line: asleep },
      { label: 'Sleep score', line: lineOf(report, 'score') },
      { label: 'Bedtime', line: lineOf(report, 'bedtime') },
      { label: 'Wake time', line: lineOf(report, 'wake') },
      { label: 'Recovery', line: lineOf(report, 'recovery') },
    ]} />
    {!isOneDay(report) && <>
      <DayChart report={report} title="Time asleep" lines={[asleep]} height={190} />
      <Rows title="By weekday" rows={weekdays.map((w) => ({
        id: String(w.weekday), label: WEEKDAYS[w.weekday], bar: (w.hours ?? 0) / most, value: amount(w.hours, 'hours'), says: 'asleep', details: `${w.nights || 'No'} ${w.nights === 1 ? 'night' : 'nights'}`,
      }))} />
    </>}
  </>
}

// ---- Habits ----------------------------------------------------------------------------

const share = ({ done, days }: { done: number; days: number }) => days ? (done / days) * 100 : null

export function Habits() {
  const { onNavigate } = useAnalytics()
  const state = useReport('habits')
  return <Part state={state} what="habits" guess={900} never="A habit counts from the first day you log it." start={{ title: 'Open Habits', onPress: () => onNavigate('habits') }}
    nothing="No habit was logged." lines={(r) => [lineOf(r, 'done'), ...rowsOf(r, 'metrics')]}>
    {(report) => <HabitsBody report={report} />}
  </Part>
}

/** A colour the owner chose, when it is one the app can draw. */
const own = (line: Line) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(line.color ?? '') ? line.color as string : colors.accent

function HabitsBody({ report }: { report: Report }) {
  const [measure, setMeasure] = useKept<'done' | 'rate'>('habits measure', 'done')
  const done = lineOf(report, 'done')
  const rate = lineOf(report, 'rate')
  const habits = rowsOf(report, 'habits')
  const metrics = rowsOf(report, 'metrics')
  const many = !isOneDay(report)
  const kept = (h: Line) => h.weekday && h.weekend ? share({ done: h.weekday.done + h.weekend.done, days: h.weekday.days + h.weekend.days }) : null
  const row = (h: Line): RowItem => {
    const all = h.cadence === 'daily' ? kept(h) : null
    const times = `${amount(h.total)} ${h.total === 1 ? 'time' : 'times'}`
    return {
      id: h.id, label: habitName(h, habits), color: own(h), note: h.archived ? 'Archived' : undefined, line: h,
      // Kept is a share of whole days, which one still running is not.
      value: all === null ? times : `${amount(all, 'percent')} kept`,
      details: all === null ? undefined : `${times}, weekdays ${amount(share(h.weekday), 'percent')}, weekends ${amount(share(h.weekend), 'percent')}`,
      mini: <Spark report={report} line={h} color={own(h)} most={h.target > 0 && h.cadence === 'daily' ? h.target : undefined} />,
      ...(many ? { sheet: () => <>
        <Figures items={[{ label: 'Done', line: h }, ...(all === null ? [] : [
          { label: 'Days kept', line: h, value: amount(all, 'percent'), note: '' }, { label: 'On weekdays', line: h, value: amount(share(h.weekday), 'percent'), note: '' }, { label: 'On weekends', line: h, value: amount(share(h.weekend), 'percent'), note: '' }])]} />
        <DayChart report={report} title="By day" lines={[h]} hues={new Map([[h.id, own(h)]])} />
      </> } : {}),
    }
  }
  const daily = habits.filter((h) => h.cadence === 'daily')
  const other = habits.filter((h) => h.cadence !== 'daily')
  return <>
    <Figures items={[
      { label: 'Daily habits kept', line: rate },
      { label: 'Habits done', line: done },
      { label: 'Habits logged', line: done, value: `${amount(habits.filter((h) => h.total).length)} of ${habits.length}`, note: '' },
    ]} />
    {many && <DayChart report={report} title="By day" lines={[measure === 'done' ? done : rate]} most={measure === 'rate' ? 100 : undefined} none={(today) => measure === 'rate' && today ? 'Not over yet' : 'None due'}
      actions={<Choice name="Show" value={measure} onChange={setMeasure} options={[['done', 'Habits done'], ['rate', 'Daily habits kept']]} />} />}
    {daily.length > 0 && <Rows title="Daily habits" first={12} rows={daily.map(row)} />}
    {other.length > 0 && <Rows title="Weekly and monthly habits" rows={other.map(row)} />}
    {many && metrics.map((m) => <DayChart key={m.id} report={report} kind="lines" title={m.label} lines={[m]} hues={new Map([[m.id, own(m)]])} height={140} none="No reading"
      note={`${amount(m.total)}${m.unit ? ` ${m.unit}` : ''} on average${moveOf(m) ? `, ${moveOf(m)}` : ''}`} />)}
  </>
}

// ---- Spending --------------------------------------------------------------------------

/** While Money's balances are hidden nothing here is asked for or drawn: shares and changes give amounts away too. */
export function Spending() {
  const [hidden, hide] = useHideBalances()
  if (!hidden) return <Shown />
  return <Note title="Balances are hidden" text="Spending is hidden along with them, here and in Money."><Btn title="Show balances" icon={EyeIcon} onPress={() => hide(false)} style={st.button} /></Note>
}

function Shown() {
  const { onNavigate } = useAnalytics()
  const state = useReport('spending')
  // True whether no account is connected or one is and nothing of it has posted: the answer does not say which.
  return <Part state={state} what="spending" guess={900} never="Spending comes from the accounts connected in Money, once their first transactions have posted." start={{ title: 'Open Money', onPress: () => onNavigate('money') }}>
    {(report) => <SpendingBody report={report} />}
  </Part>
}

function SpendingBody({ report }: { report: Report }) {
  const { today } = useAnalytics()
  const categories = rowsOf(report, 'categories').filter((l) => l.total)
  const months = (report.breakdowns.months ?? []) as Month[]
  const most = Math.max(1, ...months.map((m) => m.spending ?? 0))
  const short = shortMonths(report, today)
  const many = !isOneDay(report)
  return <>
    <Figures items={[{ label: 'Spending', line: lineOf(report, 'spending') }, { label: 'Money in', line: lineOf(report, 'income') }]} />
    {many && <DayChart report={report} title="Spending by day" lines={[lineOf(report, 'spending')]} height={190} />}
    <Rows title="Categories" first={6} empty="Nothing was spent." rows={categories.map((l): RowItem => ({
      id: l.id, label: l.label, bar: (l.total ?? 0) / categories[0].total!, value: amount(l.total, 'usd'), line: l,
      ...(many && l.values ? { sheet: () => <><Figures items={[{ label: 'Spent', line: l }]} /><DayChart report={report} title="By day" lines={[l]} /></> } : {}),
    }))} />
    {months.length > 1 && <Rows title="Months" first={6} rows={months.map((m) => ({
      id: m.month, label: monthLabel(m.month, today), bar: (m.spending ?? 0) / most, value: amount(m.spending, 'usd'),
      note: m.missing.length ? `Short: days missing from ${namesMissing(report, m)}` : m.complete ? undefined : 'Part of the month',
    }))} />}
    {short.length > 0 && <Quiet>{short.join(' ')}</Quiet>}
  </>
}

// ---- Machines --------------------------------------------------------------------------

export function Machines() {
  const { onNavigate } = useAnalytics()
  const power = useReport('fleet-power')
  const connectors = useReport('connectors')
  return <>
    <Part title="Power the fleet used" guess={600} day={512} state={power} what="power readings" never="Turn Fleet on, and each machine’s power is counted from its first reading." start={{ title: 'Open Fleet', onPress: () => onNavigate('fleet') }}>
      {(report) => <Power report={report} />}
    </Part>
    <Part title="Connectors that failed" guess={600} state={connectors} what="connector calls or checks" never="Calls agents make to connected apps, and Totem’s own reads of them, are counted here as they happen.">
      {(report) => <>
        <Figures items={[
          { label: 'Failed calls', line: lineOf(report, 'failedCalls') },
          { label: 'Calls', line: lineOf(report, 'calls') },
          { label: 'Failed checks', line: lineOf(report, 'failedChecks') },
          { label: 'Checks', line: lineOf(report, 'checks') },
        ]} />
        <Failures report={report} title="Calls by agents" failed="failedCalls" all="calls" />
        <Failures report={report} title="Checks by Totem" failed="failedChecks" all="checks" />
      </>}
    </Part>
  </>
}

function Power({ report }: { report: Report }) {
  const machines = rowsOf(report, 'machines')
  const shown = largest(machines, 6, 'other machines')
  const hues = useHues('machines', shown.map((l) => l.id).filter((id) => id !== 'rest'))
  const rate = report.breakdowns.rate as { centsPerKwh: number; source: string; state: string | null } | undefined
  return <>
    <Figures items={[
      { label: 'Energy', line: lineOf(report, 'energy') },
      { label: 'Cost', line: lineOf(report, 'cost') },
      ...(rate ? [{ label: 'Price of a kWh', line: lineOf(report, 'cost'), value: `${amount(rate.centsPerKwh)}¢`, note: rate.source === 'custom' ? 'Set in Fleet' : rate.state ? `${rate.state} average` : 'US average' }] : []),
    ]} />
    {!isOneDay(report) && shown.length > 0 && <DayChart report={report} title="Energy by day" lines={shown} hues={hues} none="No reading" />}
    <Rows title="Machines" first={5} rows={machines.map((l) => ({ id: l.id, label: l.label, color: hues.get(l.id) ?? REST_HUE, value: amount(l.total, 'kWh'), line: l }))} />
  </>
}

/** What failed, of how many, and on which days. */
function Failures({ report, title, failed, all }: { report: Report; title: string; failed: string; all: string }) {
  const { today } = useAnalytics()
  const lines = rowsOf(report, failed).filter((l) => l.total)
  const of = new Map(rowsOf(report, all).map((l) => [l.id, l.total]))
  const when = inDays(report.range, today)
  return <Rows title={title} first={4} empty={lineOf(report, failed).total === null ? `Not recorded ${when}.` : lineOf(report, all).total ? `None failed ${when}.` : `There were none ${when}.`}
    rows={lines.map((l) => ({ id: l.id, label: l.label, value: `${amount(l.total)} of ${amount(of.get(l.id))}`, says: 'failed', line: l, mini: <Spark report={report} line={l} /> }))} />
}
