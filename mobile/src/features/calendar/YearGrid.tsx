// Year (.year): twelve mini months; a dot under any day with an event. Give each
// month enough room for two-digit dates even on compact phones.
import React, { useMemo } from 'react'
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Press } from '../../ui/kit'
import { FAB_CLEARANCE } from '../../shell/Screen'
import { addDays, isToday, parseDate, sameDay, startOfMonth, startOfWeek, type CalEvent } from './dates'

const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

interface MiniMonthProps {
  anchor: Date
  month: Date
  eventDays: Set<string>
  onPickDay: (d: Date) => void
  onPickMonth: (d: Date) => void
}

function MiniMonth({ anchor, month, eventDays, onPickDay, onPickMonth }: MiniMonthProps) {
  const gridStart = startOfWeek(startOfMonth(month))
  const cells = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i))
  return (
    <View style={st.mini}>
      <Press onPress={() => onPickMonth(month)} style={{ paddingBottom: 6, alignSelf: 'flex-start' }}>
        <T size={15} weight={600}>{month.toLocaleDateString([], { month: 'long' })}</T>
      </Press>
      <View style={st.row7}>
        {DOW.map((d, i) => <T key={i} size={11} muted align="center" style={st.cell7}>{d}</T>)}
      </View>
      <View style={[st.row7, { flexWrap: 'wrap' }]}>
        {cells.map((d) => {
          // Days of the neighbouring months hold their place but show nothing.
          if (d.getMonth() !== month.getMonth()) return <View key={d.getTime()} style={[st.cell7, st.day]} />
          const today = isToday(d)
          const has = eventDays.has(d.toDateString())
          return (
            <Press key={d.getTime()} onPress={() => onPickDay(d)} style={[st.cell7, st.day, sameDay(d, anchor) && st.selected, today && { backgroundColor: colors.accent }]}>
              <T size={12} numberOfLines={1} adjustsFontSizeToFit lineHeight={15} color={today ? colors.bg : colors.text}>{d.getDate()}</T>
              {has ? <View style={[st.dot, { backgroundColor: today ? colors.bg : colors.accent }]} /> : null}
            </Press>
          )
        })}
      </View>
    </View>
  )
}

interface YearGridProps {
  anchor: Date
  events: CalEvent[]
  onPickDay: (d: Date) => void
  onPickMonth: (d: Date) => void
  refreshing: boolean
  onRefresh: () => void
}

export default function YearGrid({ anchor, events, onPickDay, onPickMonth, refreshing, onRefresh }: YearGridProps) {
  const { width, fontScale } = useWindowDimensions()
  // The outer 16pt gutters each give 5pt back to the months' own padding.
  const columns = Math.max(1, Math.floor((width - 22) / (140 * fontScale)))
  const eventDays = useMemo(() => {
    const s = new Set<string>()
    for (const e of events) s.add(parseDate(e.start).toDateString())
    return s
  }, [events])
  const months = Array.from({ length: 12 }, (_, m) => new Date(anchor.getFullYear(), m, 1))
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={st.year}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.muted} />}
    >
      {months.map((m) => (
        <View key={m.getTime()} style={[st.slot, { width: `${100 / columns}%` }]}>
          <MiniMonth anchor={anchor} month={m} eventDays={eventDays} onPickDay={onPickDay} onPickMonth={onPickMonth} />
        </View>
      ))}
    </ScrollView>
  )
}

const st = StyleSheet.create({
  year: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -5, paddingBottom: FAB_CLEARANCE },
  slot: { padding: 5 },
  mini: { backgroundColor: colors.bg2, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 6 },
  row7: { flexDirection: 'row' },
  cell7: { width: '14.2857%' },
  selected: { borderWidth: 1, borderColor: colors.accent },
  day: { aspectRatio: 1, minHeight: 22, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', bottom: 1, width: 3, height: 3, borderRadius: 1.5 },
})
