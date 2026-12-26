import { useMemo, useState } from 'react'
import { addDays, dateKey, parseDateKey } from '../todos/format'
import { cashflow, type Flow } from './cashflow'
import type { Transaction } from './types'

export const intervals = [
  { value: 'day', label: 'Daily' },
  { value: 'week', label: 'Weekly' },
  { value: 'month', label: 'Monthly' },
  { value: 'year', label: 'Yearly' },
] as const
type Interval = typeof intervals[number]['value']
type ChartStyle = 'Bars' | 'Lines'

function periodKey(day: string, interval: Interval) {
  if (interval === 'year') return day.slice(0, 4)
  if (interval === 'month') return day.slice(0, 7)
  if (interval === 'week') return addDays(day, -((parseDateKey(day)!.getDay() + 6) % 7))
  return day
}

function shift(key: string, interval: Interval, by: number) {
  if (interval === 'year') return String(Number(key) + by)
  if (interval !== 'month') return addDays(key, by * (interval === 'week' ? 7 : 1))
  const date = parseDateKey(key + '-01')!
  date.setMonth(date.getMonth() + by)
  return dateKey(date).slice(0, 7)
}

const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' })
const dayLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const tickMonth = new Intl.DateTimeFormat('en-US', { month: 'short' })
const tickDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

function periodLabels(key: string, interval: Interval, current: string) {
  if (interval === 'year') return { label: key === current ? key + ' YTD' : key, tick: key }
  if (interval === 'month') {
    const start = parseDateKey(key + '-01')!
    return { label: monthLabel.format(start), tick: tickMonth.format(start) }
  }
  const start = parseDateKey(key)!
  return { label: (interval === 'week' ? 'Week of ' : '') + dayLabel.format(start), tick: tickDay.format(start) }
}

export function flowPeriods(transactions: Transaction[], interval: Interval, today: string, anchor = today) {
  const groups = new Map<string, Transaction[]>()
  const current = periodKey(today, interval)
  let oldest = current
  for (const tx of transactions) {
    if (tx.date > today) continue
    const key = periodKey(tx.date, interval)
    if (key < oldest) oldest = key
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(tx)
  }

  const target = periodKey(anchor, interval)
  const selected = target >= oldest && target <= current ? target : current
  const count = interval === 'day' ? 14 : 12
  let end = current
  while (shift(end, interval, -count) >= selected) end = shift(end, interval, -count)

  const periods = []
  for (let i = 0; i < count; i++) {
    const key = shift(end, interval, -i)
    if (key < oldest) break
    const rows = groups.get(key) ?? []
    periods.push({
      key, rows, flow: cashflow(rows, 'total')[0] as Flow | undefined,
      ...periodLabels(key, interval, current),
    })
  }
  const older = selected > oldest ? shift(selected, interval, -1) : ''
  const newer = selected < current ? shift(selected, interval, 1) : ''
  return { periods, selected, older, newer }
}

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumSignificantDigits: 3 })

export function flowChart(periods: ReturnType<typeof flowPeriods>['periods']) {
  const peak = Math.max(...periods.map(({ flow }) => Math.max(flow?.income ?? 0, flow?.spending ?? 0)))
  if (!periods.some(p => p.flow)) return null
  const unit = 10 ** Math.floor(Math.log10(Math.max(peak, 0.04) / 4))
  const step = Math.max(0.01, Math.ceil(peak / (4 * unit)) * unit)
  const ticks = [4, 3, 2, 1, 0].map(i => dollars.format(i * step))
  const points = periods.map(({ key, tick, label, flow }, i) => ({
    key, tick, label, flow,
    x: (i + 0.5) * 100 / periods.length,
    income: (flow?.income ?? 0) * 25 / step,
    spending: (flow?.spending ?? 0) * 25 / step,
  }))
  return { ticks, points }
}

export function useCashFlow(transactions: Transaction[]) {
  const today = dateKey(new Date())
  const [interval, setInterval] = useState<Interval>('month')
  const [style, setStyle] = useState<ChartStyle>('Bars')
  const [anchor, setAnchor] = useState('')
  const { periods, selected, older, newer } = useMemo(
    () => flowPeriods(transactions, interval, today, anchor || today), [transactions, interval, today, anchor],
  )
  const chosen = periods.find(p => p.key === selected)!
  const rows = useMemo(() => [...chosen.rows].sort((a, b) => b.date.localeCompare(a.date)), [chosen])
  const chart = flowChart([...periods].reverse())
  function choose(key: string) {
    if (key === periodKey(today, interval)) return setAnchor('')
    if (interval === 'year') return setAnchor(key + '-12-31')
    const last = interval === 'month' ? addDays(shift(key, interval, 1) + '-01', -1)
      : interval === 'week' ? addDays(key, 6) : key
    setAnchor(last)
  }
  return { interval, changeInterval: setInterval, style, setStyle, periods, chosen, choose, chart, rows, older, newer }
}
