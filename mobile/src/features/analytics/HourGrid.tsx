// A weekday by hour grid. Tap an hour, or swipe up and down with VoiceOver; the hour in hand is
// written out above it. Its list gives one weekday's hours at a time.
import React, { useMemo, useState } from 'react'
import { ScrollView, View, useWindowDimensions } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Svg, { G, Path, Rect, Text as SvgText } from 'react-native-svg'
import { HOURS, hourSpan } from '../../lib/analytics/plot'
import { WEEKDAYS } from '../../lib/analytics/range'
import { amount, amountOf } from '../../lib/analytics/report'
import { busiest, type Weekday } from '../../lib/analytics/reports/grids'
import { alpha, colors, fonts, textAlpha } from '../../theme'
import { tap } from '../../ui/haptics'
import { T } from '../../ui/Text'
import { Framed } from './Chart'
import { Choice } from './controls'
import { st } from './parts'
import { hatch } from './shapes'

const average = ({ days, hours }: Weekday, hour: number) => Number((hours[hour] / days).toFixed(1))
/** One hue, from the page to the accent; nothing is the page's own grey. */
const shade = (share: number) => share ? alpha(colors.accent, .18 + share * .82) : colors.bg3

/** Of `one` day, its own hours and no average; `waiting` says why that day has none yet, in the room they will take. */
export function HourGrid({ title, rows, one, waiting }: { title: string; rows: Weekday[]; one: boolean; waiting: string }) {
  const { width: screen, fontScale } = useWindowDimensions()
  const [width, resize] = useState(screen - 36)
  const [held, hold] = useState<number | null>(null)
  const drawn = rows.length ? rows : [{ weekday: 0, days: 0, hours: [] }]
  const most = Math.max(0, ...drawn.flatMap((r) => r.days ? r.hours.map((_, h) => average(r, h)) : []))
  const top = busiest(rows)
  const last = drawn.length * 24 - 1
  const at = Math.min(last, held ?? (top ? rows.findIndex((r) => r.weekday === top.weekday) * 24 + top.hour : 0))
  const letter = 11 * Math.min(1.5, Math.max(1, fontScale))
  const gutter = one ? 0 : letter * 2.6
  const tall = one ? 40 : Math.max(22, letter * 1.8)
  const cell = (width - gutter) / 24
  const read = (i: number): [string, string] => {
    if (!rows.length) return ['By hour', waiting]
    const row = drawn[Math.floor(i / 24)]
    const day = WEEKDAYS[row.weekday]
    if (!row.days) return [day, `No finished ${day} recorded`]
    return [`${day}, ${hourSpan(i % 24)}`, amountOf(average(row, i % 24), 'messages') + (one ? '' : ` on average over ${row.days} ${row.days === 1 ? day : `${day}s`}`)]
  }
  const gesture = useMemo(() => {
    const pick = (x: number, y: number) => {
      const next = Math.min(drawn.length - 1, Math.max(0, Math.floor(y / tall))) * 24 + Math.min(23, Math.max(0, Math.floor((x - gutter) / cell)))
      hold((was) => { if (was !== next) tap(); return next })
    }
    const pan = Gesture.Pan().runOnJS(true).maxPointers(1).activateAfterLongPress(220).onStart((e) => pick(e.x, e.y)).onUpdate((e) => pick(e.x, e.y))
    return Gesture.Race(pan, Gesture.Tap().runOnJS(true).maxDuration(250).onEnd((e, ok) => { if (ok) pick(e.x, e.y) }))
  }, [drawn.length, tall, gutter, cell])
  const height = drawn.length * tall
  const [name, text] = read(at)
  return <Framed title={title} table={<Hours rows={rows} waiting={waiting} />}>
    <View accessible accessibilityRole="adjustable" accessibilityLabel={title} accessibilityValue={{ text: `${name}: ${text}` }} accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => hold(Math.min(last, Math.max(0, at + (e.nativeEvent.actionName === 'increment' ? 1 : -1))))} style={{ gap: 10 }}>
      <View style={{ gap: 1 }}><T size={13} color={textAlpha(72)}>{name}</T><T weight={600}>{text}</T></View>
      <GestureDetector gesture={gesture}>
        <View collapsable={false} style={{ height: height + letter * 1.8 }} onLayout={(e) => resize(e.nativeEvent.layout.width)}>
          <Svg width={width} height={height + letter * 1.8}>
            {drawn.map((r, n) => <G key={r.weekday}>
              {!one && <SvgText x={0} y={n * tall + tall / 2 + letter * .35} fontSize={letter} fontFamily={fonts[400]} fill={colors.muted}>{WEEKDAYS[r.weekday].slice(0, 3)}</SvgText>}
              {r.days ? r.hours.map((_, h) => <Rect key={h} x={gutter + h * cell + 1} y={n * tall + 1} width={cell - 2} height={tall - 2} rx={2} fill={shade(most && average(r, h) / most)} />)
                : <Path d={hatch(gutter + 1, width - 1, n * tall + 1, (n + 1) * tall - 1)} stroke={textAlpha(20)} strokeWidth={1} />}
            </G>)}
            {rows.length > 0 && <Rect x={gutter + (at % 24) * cell} y={Math.floor(at / 24) * tall} width={cell} height={tall} rx={3} fill="none" stroke={colors.text} strokeWidth={1.5} />}
            {HOURS.map((h, n) => n % (letter > 13 ? 12 : 6) ? null : <SvgText key={h} x={gutter + n * cell + 1} y={height + letter * 1.4} fontSize={letter} fontFamily={fonts[400]} fill={colors.muted}>{h}</SvgText>)}
          </Svg>
        </View>
      </GestureDetector>
    </View>
    {/* With nothing to measure it only keeps its room. */}
    <View accessible={most > 0} accessibilityElementsHidden={!most} importantForAccessibility={most ? 'auto' : 'no-hide-descendants'} accessibilityLabel={`The brightest is ${amountOf(most, 'messages')} in an hour${one ? '' : ', on average'}`}
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, opacity: most ? 1 : 0 }}>
      <T size={13} color={textAlpha(72)}>0</T>
      {[0, .25, .5, .75, 1].map((s) => <View key={s} style={{ width: 16, height: 10, borderRadius: 2, backgroundColor: shade(s) }} />)}
      <T size={13} color={textAlpha(72)}>{amountOf(most, 'messages')} in an hour{one ? '' : ', on average'}</T>
    </View>
  </Framed>
}

function Hours({ rows, waiting }: { rows: Weekday[]; waiting: string }) {
  const [day, pick] = useState(String(busiest(rows)?.weekday ?? rows[0]?.weekday ?? 0))
  const row = rows.find((r) => String(r.weekday) === day)
  return <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 48, gap: 8 }}>
    {rows.length > 1 && <Choice name="Weekday" value={day} onChange={pick} options={rows.map((r) => [String(r.weekday), WEEKDAYS[r.weekday].slice(0, 3)])} />}
    {!row?.days ? <T color={textAlpha(72)}>{row ? `No finished ${WEEKDAYS[row.weekday]} recorded.` : waiting}</T> : HOURS.map((_, h) => <View key={h} accessible style={[st.row, st.rule, { flexDirection: 'row', justifyContent: 'space-between' }]}>
      <T>{hourSpan(h)}</T><T weight={600} style={st.number}>{amount(average(row, h))}</T>
    </View>)}
  </ScrollView>
}
