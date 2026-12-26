// The page's controls: the groups, a choice between a few things, and the one set of dates.
import React, { useRef } from 'react'
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native'
import { UNITS, addDays, canGoForward, checkDates, rangeLabel, rangeOf, spanLabel, step, toToday, unitName, withUnit } from '../../lib/analytics/range'
import { ArrowsRightLeftIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, Hi } from '../../lib/icons'
import { alpha, colors, radius, textAlpha } from '../../theme'
import { Btn, IconBtn, Press } from '../../ui/kit'
import { showMenu } from '../../ui/menu'
import { T } from '../../ui/Text'
import DateField from '../calendar/DateField'
import { useAnalytics } from './page'

/** Text so large that things side by side go under each other. */
export const useBig = () => useWindowDimensions().fontScale > 1.3

/** The groups, scrolled to the one that is open. */
export function Groups({ groups, value, onChange }: { groups: { value: string; label: string }[]; value: string; onChange: (value: string) => void }) {
  const scroller = useRef<ScrollView>(null)
  const { width } = useWindowDimensions()
  return <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 8 }}>
    {groups.map(({ value: id, label }) => {
      const on = id === value
      return <Press key={id} haptic accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => onChange(id)}
        onLayout={(e) => { if (on) { const { x, width: own } = e.nativeEvent.layout; scroller.current?.scrollTo({ x: Math.max(0, x + own / 2 - width / 2), animated: false }) } }}
        style={[st.group, on && { borderBottomColor: colors.accent }]}>
        <T size={15} weight={on ? 600 : 400} color={on ? colors.text : textAlpha(72)}>{label}</T>
      </Press>
    })}
  </ScrollView>
}

/** One of a few. A choice that does not fit the row goes under it, never out of sight. */
export function Choice<V extends string>({ name, options, value, onChange }: { name: string; options: [V, string][]; value: V; onChange: (value: V) => void }) {
  return <View style={st.choice} accessibilityLabel={name}>
    {options.map(([id, label]) => {
      const on = id === value
      return <Press key={id} haptic accessibilityRole="button" accessibilityLabel={`${name}: ${label}`} accessibilityState={{ selected: on }} hitSlop={{ top: 4, bottom: 4 }}
        onPress={() => onChange(id)} style={[st.seg, on && { backgroundColor: colors.bg3 }]}>
        <T size={14} align="center" weight={on ? 600 : 400} color={on ? colors.text : textAlpha(72)}>{label}</T>
      </Press>
    })}
  </View>
}

/** One of several, in a menu. */
export function Picker<V extends string>({ name, options, value, onChange }: { name: string; options: [V, string][]; value: V; onChange: (value: V) => void }) {
  const label = options.find(([id]) => id === value)?.[1] ?? ''
  return <Press accessibilityRole="button" accessibilityLabel={`${name}: ${label}`} style={st.picker}
    onPress={() => showMenu(options.map(([id, text]) => ({ label: text, onPress: () => onChange(id) })), { title: name })}>
    <T size={14} weight={500} style={{ flexShrink: 1 }}>{label}</T>
    <Hi icon={ChevronDownIcon} size={15} color={textAlpha(72)} />
  </Press>
}

/** Every page shows the days chosen here. */
export function DateBar() {
  const { view, today, setView } = useAnalytics()
  const big = useBig()
  const range = rangeOf(view, today)
  const label = rangeLabel(view, today)
  const forward = canGoForward(view, today)
  const unit = UNITS.find((u) => u.id === view.unit)!.label
  const choose = () => showMenu(UNITS.map((u) => ({ label: u.id === view.unit ? `${u.label} (now)` : u.label, onPress: () => setView(withUnit(view, u.id, today)) })), { title: 'Length of time' })
  const name = <Press haptic={false} accessibilityRole="button" accessibilityLabel={`${label}, ${unit}`} accessibilityHint="Choose the length of time" accessibilityLiveRegion="polite" onPress={choose} style={[st.when, !big && { flex: 1 }]}>
    <T size={16} weight={600} align="center">{label}</T>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <T size={13} color={textAlpha(72)}>{label === spanLabel(range, today) || range.days === 1 ? unit : `${unit}, ${spanLabel(range, today)}`}</T>
      <Hi icon={ChevronDownIcon} size={13} color={textAlpha(72)} />
    </View>
  </Press>
  return <View style={{ paddingHorizontal: 8, paddingVertical: 2 }}>
    {big && name}
    <View style={[st.bar, big && { flexWrap: 'wrap', justifyContent: 'center' }]}>
      <IconBtn icon={ChevronLeftIcon} box={44} label={`Previous ${unitName[view.unit]}`} onPress={() => setView(step(view, -1, today))} />
      {!big && name}
      <IconBtn icon={ChevronRightIcon} box={44} label={`Next ${unitName[view.unit]}`} disabled={!forward} onPress={() => setView(step(view, 1, today))} />
      {forward && <Btn compact title="Today" label="Back to today" hitSlop={{ top: 4, bottom: 4 }} style={{ minHeight: 36 }} onPress={() => setView(toToday(view, today))} />}
      <Press haptic accessibilityRole="switch" accessibilityLabel="Compare with the days before" accessibilityState={{ checked: view.compare }} hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
        onPress={() => setView({ ...view, compare: !view.compare })} style={[st.compare, view.compare && { backgroundColor: alpha(colors.accent, .18), borderColor: alpha(colors.accent, .5) }]}>
        <Hi icon={ArrowsRightLeftIcon} size={18} color={view.compare ? colors.text : textAlpha(72)} />
      </Press>
    </View>
    {view.unit === 'custom' && <CustomDates key={`${range.from} ${range.to}`} />}
  </View>
}

/** A day as the picker holds it: noon here, so no zone or clock change moves it to another. */
const dateOf = (day: string) => new Date(`${day}T12:00:00`)
const dayOf = (date: Date) => addDays('2000-01-01', Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(2000, 0, 1)) / 86_400_000))

/** Two days to choose. The page shows them as soon as they make sense, and keeps the last good pair until then. */
function CustomDates() {
  const { view, today, setView } = useAnalytics()
  const range = rangeOf(view, today)
  const [days, setDays] = React.useState({ from: range.from, to: range.to })
  const problem = checkDates(days.from, days.to, today)
  const change = (next: typeof days) => {
    setDays(next)
    if (!checkDates(next.from, next.to, today)) setView({ ...view, unit: 'custom', from: next.from, on: next.to })
  }
  return <View style={{ paddingHorizontal: 8, paddingBottom: 8, gap: 6 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, justifyContent: 'center' }}>
      <DateField mode="date" label="From" value={dateOf(days.from)} onChange={(d) => change({ ...days, from: dayOf(d) })} />
      <T muted>to</T>
      <DateField mode="date" label="To" value={dateOf(days.to)} onChange={(d) => change({ ...days, to: dayOf(d) })} />
    </View>
    {problem && <T size={13} align="center" color={colors.red} accessibilityRole="alert">{problem}</T>}
  </View>
}

const st = StyleSheet.create({
  group: { minHeight: 44, paddingHorizontal: 11, justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
  choice: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, padding: 4, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg2 },
  seg: { flexGrow: 1, minHeight: 36, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  picker: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  when: { minHeight: 48, paddingVertical: 4, alignItems: 'center', justifyContent: 'center' },
  compare: { width: 40, height: 36, marginLeft: 2, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
})
