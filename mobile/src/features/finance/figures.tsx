import React, { createContext, useContext } from 'react'
import { StyleSheet, View } from 'react-native'
import Svg, { Polyline } from 'react-native-svg'
import { accountLabel, headlineAge, showStale, subtotal, trendPoints } from '../../lib/finance/cashflow'
import type { Account, Money } from '../../lib/finance/types'
import { parseDateKey } from '../../lib/todos/format'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn } from '../../ui/kit'

export const Hidden = createContext(false)
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// Hidden values never reach the native text or its accessibility label.
export function useAmount() {
  const hidden = useContext(Hidden)
  return (value: number | null, currency = 'USD', plus = false) => {
    if (value == null) return '—'
    if (hidden) return '••••••'
    const formatted = currency === 'USD' ? usd.format(value) : `${value.toLocaleString()} ${currency}`
    return (plus && value > 0 ? '+' : '') + formatted
  }
}

export function day(date: string, year = false) {
  return parseDateKey(date)?.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: year ? 'numeric' : undefined })
}

export function accountName(account?: Account) {
  if (!account) return ''
  return accountLabel(account) + (showStale(account) ? ' · Stale' : '')
}

export function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <View style={st.section}>
      <View style={st.actions}>
        <T size={18} weight={600} accessibilityRole="header" style={{ flexGrow: 1 }}>{title}</T>
        {action}
      </View>
      {children}
    </View>
  )
}

export function Entry({ name, value, detail, note, warn }: {
  name: string; value: string; detail?: string; note?: string; warn?: boolean
}) {
  return (
    <View style={st.entry}>
      <View style={{ flex: 1 }}>
        <T weight={500}>{name}</T>
        {detail ? <T size={13} muted>{detail}</T> : null}
      </View>
      <View style={{ maxWidth: '48%' }}>
        <T weight={500} style={st.num} align="right">{value}</T>
        {note ? <T size={13} align="right" color={warn ? colors.amber : colors.muted}>{note}</T> : null}
      </View>
    </View>
  )
}

/** The button under a list that `folded` shortened; nothing when every row is drawn. */
export function ShowAll({ total, shown, all, toggle }: { total: number; shown: number; all: boolean; toggle: () => void }) {
  if (!all && shown === total) return null
  return <Btn compact kind="ghost" title={all ? 'Show less' : `Show all ${total}`} onPress={toggle} />
}

export function Stats({ rows, large }: { rows: [string, string, string?][]; large?: boolean }) {
  return (
    <View style={[st.actions, large && { alignItems: 'flex-end', gap: 12 }]}>
      {rows.map(([title, amount, color]) => (
        <View key={title} style={large ? { flex: 1 } : { flexGrow: 1 }}>
          <T muted={!color} color={color} size={13}>{title}</T>
          <T weight={large ? 700 : 600} size={large ? 18 : 14} numberOfLines={1} adjustsFontSizeToFit style={st.num}>{amount}</T>
        </View>
      ))}
    </View>
  )
}

function Trend({ points }: { points: Money['snapshots'] }) {
  const amount = useAmount()
  const first = points[0]
  const last = points[points.length - 1]
  return (
    <View>
      <View accessible accessibilityLabel={`Daily net worth from ${amount(first.netWorth)} to ${amount(last.netWorth)}`}>
        <Svg width="100%" height={84} viewBox="0 0 500 84" preserveAspectRatio="none">
          <Polyline points={trendPoints(points)} stroke={colors.accent} strokeWidth={2} fill="none" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </Svg>
      </View>
      <View style={st.actions}>
        <T size={13} muted>{day(first.date, true)}</T>
        <T size={13} weight={600} style={st.num}>{amount(last.netWorth - first.netWorth, 'USD', true)}</T>
        <T size={13} muted>{day(last.date, true)}</T>
      </View>
    </View>
  )
}

export function Headline({ data }: { data: Money }) {
  const amount = useAmount()
  const hidden = useContext(Hidden)
  const { totals, snapshots } = data
  const { stale, label, age } = headlineAge(data)
  return (
    <View style={st.group}>
      <View>
        <T size={15} muted={!stale} color={stale ? colors.amber : undefined}>
          {label ? 'Net worth · ' + label : 'Net worth'}
        </T>
        <T size={34} weight={700} style={st.num} adjustsFontSizeToFit numberOfLines={1}>{amount(totals.estimate?.netWorth ?? totals.netWorth)}</T>
        {age ? <T size={13} muted>{age}</T> : null}
        {snapshots.length < 2 && !totals.incomplete ? <T size={13} muted>Trend starts after two daily snapshots.</T> : null}
      </View>
      <Stats large rows={(['cash', 'debt', 'invested'] as const).map(group => {
        const { value, status } = subtotal(data, group)
        const title = group[0].toUpperCase() + group.slice(1)
        return status ? [title + ' · ' + status, amount(value), colors.amber] : [title, amount(value)]
      })} />
      {!hidden && snapshots.length > 1 ? <Trend points={snapshots} /> : null}
    </View>
  )
}

export const st = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 6, width: '100%', maxWidth: 720, alignSelf: 'center', gap: 22 },
  section: { gap: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line, paddingTop: 18 },
  group: { gap: 10 },
  proposal: { gap: 10, padding: 16 },
  accounts: { gap: 10, marginBottom: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  entry: { flexDirection: 'row', alignItems: 'baseline', gap: 10, paddingVertical: 3 },
  num: { fontVariant: ['tabular-nums'] },
  track: { height: 4, backgroundColor: colors.line, borderRadius: 3, overflow: 'hidden' },
  bar: { height: '100%', backgroundColor: colors.accent },
})
