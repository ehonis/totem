import React, { useContext, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import Svg, { Polyline } from 'react-native-svg'
import { cashflow, type Flow } from '../../lib/finance/cashflow'
import type { Money, Transaction } from '../../lib/finance/types'
import { intervals, useCashFlow } from '../../lib/finance/useCashFlow'
import { ChevronLeftIcon, ChevronRightIcon } from '../../lib/icons'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, IconBtn, Press, Segmented } from '../../ui/kit'
import { Select } from '../settings/ui'
import { accountName, day, Entry, Hidden, Section, Stats, st, useAmount } from './figures'

function Spending({ title, rows }: { title: string; rows: Flow[] }) {
  const hidden = useContext(Hidden)
  const amount = useAmount()
  const [all, setAll] = useState(false)
  const expenses = rows.filter((row) => row.spending > 0)
  if (!expenses.length) return null
  return (
    <View style={st.group}>
      <T size={15} weight={600}>{title}</T>
      {(all ? expenses : expenses.slice(0, 5)).map((row) => (
        <View key={row.name}>
          <Entry name={row.name} value={amount(row.spending)} />
          {!hidden ? (
            <View style={st.track}>
              <View style={[st.bar, { width: `${row.spending / expenses[0].spending * 100}%` }]} />
            </View>
          ) : null}
        </View>
      ))}
      {expenses.length > 5 ? <Btn compact kind="ghost" title={all ? 'Show less' : `Show all ${expenses.length}`} onPress={() => setAll(!all)} /> : null}
    </View>
  )
}

function Transactions({ rows, accounts }: { rows: Transaction[]; accounts: Money['accounts'] }) {
  const amount = useAmount()
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(20)
  const [accountId, setAccountId] = useState('all')
  const filter = accounts.some(a => a.id === accountId) ? accountId : 'all'
  const selected = filter === 'all' ? rows : rows.filter((tx) => tx.accountId === filter)
  const options = accounts.map((a) => ({ value: a.id, label: accountName(a) }))
  return (
    <View style={st.group}>
      <Btn title={open ? 'Hide transactions' : `Transactions (${rows.length})`} onPress={() => setOpen(!open)} />
      {open ? (
        <>
          <Select
            label="Filter transactions by account"
            value={filter}
            options={[{ value: 'all', label: 'All accounts' }, ...options]}
            onChange={(v) => { setAccountId(v); setLimit(20) }}
          />
          {selected.slice(0, limit).map((tx) => (
            <Entry
              key={tx.id} name={tx.merchant} value={amount(-tx.amount || 0, tx.currency, true)}
              detail={[day(tx.date), tx.category, accountName(accounts.find((a) => a.id === tx.accountId))].filter(Boolean).join(' · ')}
              note={tx.pending ? 'Pending' : undefined}
            />
          ))}
          {!selected.length ? <T muted>{filter === 'all' ? 'No transactions in this period.' : 'No transactions for this account.'}</T> : null}
          {selected.length > limit ? <Btn title="Show more" onPress={() => setLimit(limit + 20)} /> : null}
        </>
      ) : null}
    </View>
  )
}

const series = { income: colors.away, spending: colors.accent }

function FlowPlot({ model }: { model: ReturnType<typeof useCashFlow> }) {
  const amount = useAmount()
  const { chart, chosen, choose, style } = model
  if (!chart) return <T muted>No posted cash flow in this range.</T>
  const { ticks, points } = chart
  const lines = style === 'Lines'
  return (
    <View style={plot.wrap}>
      <View style={plot.axis}>
        {ticks.map(tick => <T key={tick} size={12} muted align="right">{tick}</T>)}
      </View>
      <View style={{ flex: 1 }}>
        <View style={[StyleSheet.absoluteFill, { justifyContent: 'space-between' }]}>
          {ticks.map(tick => <View key={tick} style={plot.guide} />)}
        </View>
        {lines ? (
          <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
            {(['income', 'spending'] as const).map(field => (
              <Polyline key={field} fill="none" stroke={series[field]} strokeWidth={2}
                strokeLinejoin="round" vectorEffect="non-scaling-stroke"
                points={points.map(p => p.x + ',' + (100 - p[field])).join(' ')} />
            ))}
          </Svg>
        ) : null}
        <View style={[StyleSheet.absoluteFill, { flexDirection: 'row' }]}>
          {points.map((p, i) => (
            <Press key={p.key} accessibilityRole="button" onPress={() => choose(p.key)}
              accessibilityState={{ selected: chosen.key === p.key }}
              accessibilityLabel={p.label + (p.flow ? ', in ' + amount(p.flow.income) + ', out ' + amount(p.flow.spending) : ', no posted cash flow')}
              style={[plot.column, chosen.key === p.key && plot.selected]}>
              {(['income', 'spending'] as const).map(field => lines
                ? <View key={field} style={[plot.dot, { backgroundColor: series[field], bottom: `${p[field]}%` }]} />
                : <View key={field} style={[plot.bar, { backgroundColor: series[field], height: `${p[field]}%` }]} />)}
              {points.length <= 4 || (points.length - 1 - i) % 3 === 0 ? (
                <T size={11} numberOfLines={1} adjustsFontSizeToFit align="center" style={plot.label} muted={chosen.key !== p.key}>{p.tick}</T>
              ) : null}
            </Press>
          ))}
        </View>
      </View>
    </View>
  )
}

const plot = StyleSheet.create({
  wrap: { flexDirection: 'row', gap: 8, height: 164, marginTop: 8, marginBottom: 24, marginRight: 12 },
  axis: { justifyContent: 'space-between', marginVertical: -8 },
  guide: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line },
  column: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 2 },
  selected: { backgroundColor: 'rgba(255,255,255,0.07)', borderRadius: 5 },
  dot: { position: 'absolute', width: 6, height: 6, marginBottom: -3, borderRadius: 3 },
  bar: { width: '32%', maxWidth: 22, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  label: { position: 'absolute', bottom: -22, width: 48 },
})

export function CashFlow({ data }: { data: Money }) {
  const hidden = useContext(Hidden)
  const amount = useAmount()
  const model = useCashFlow(data.transactions)
  const { interval, changeInterval, style, setStyle, periods, chosen, choose, rows, older, newer } = model
  const { key, flow } = chosen
  const [showSpending, setShowSpending] = useState(false)
  return (
    <Section title="Cash flow">
      <View style={[st.actions, { flexWrap: 'nowrap' }]}>
        <IconBtn label="Previous period" disabled={!older} onPress={() => choose(older)} icon={ChevronLeftIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Select label={'Cash flow ' + interval} options={periods.map(p => ({ value: p.key, label: p.label }))} value={key} onChange={choose} />
        </View>
        <IconBtn label="Next period" disabled={!newer} onPress={() => choose(newer)} icon={ChevronRightIcon} />
      </View>
      <Segmented options={[...intervals]} value={interval} onChange={changeInterval} scroll />
      {!hidden && model.chart ? <Segmented options={[{ value: 'Bars', label: 'Bars' }, { value: 'Lines', label: 'Lines' }]} value={style} onChange={setStyle} /> : null}
      <Stats large rows={[
        ['Money in', amount(flow?.income ?? null), series.income],
        ['Money out', amount(flow?.spending ?? null), series.spending],
        ['Net', amount(flow?.net ?? null, 'USD', true)],
      ]} />
      {!hidden ? <FlowPlot model={model} /> : null}
      {!flow && model.chart ? <T muted>No posted cash flow for this {interval}.</T> : null}
      <T muted size={13}>{interval === 'year' && 'Yearly totals may be incomplete when account history is limited. '}Posted USD only. Inflows include refunds. Excludes transfers and investments.</T>
      {flow?.spending ? (
        <>
          <Btn title={showSpending ? 'Hide spending breakdown' : 'Spending by category and merchant'} onPress={() => setShowSpending(!showSpending)} />
          {showSpending ? (
            <View key={key} style={st.group}>
              <Spending title="Spending by category" rows={cashflow(rows, 'category')} />
              <Spending title="Top merchants" rows={cashflow(rows, 'merchant')} />
            </View>
          ) : null}
        </>
      ) : null}
      {data.transactions.length ? <Transactions rows={rows} accounts={data.accounts} /> : null}
    </Section>
  )
}
