// Charts read by touch: the day in hand is always written out above the plot, with every colour's
// name and figure, so nothing is told by colour or by a gesture alone. Tap a day, or hold and drag;
// VoiceOver swipes up and down through them. The same figures are a list behind the table button.
import React, { useMemo, useRef, useState } from 'react'
import { FlatList, StyleSheet, View, useWindowDimensions } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Svg, { Circle, G, Line as Rule, Path, Rect, Text as SvgText } from 'react-native-svg'
import { dayLabel, longDayLabel } from '../../lib/analytics/range'
import { fitting, HOURS, hourSpan, labelled, stretches } from '../../lib/analytics/plot'
import { recordedOn, REST_HUE, type Line, type Report } from '../../lib/analytics/report'
import { TableCellsIcon } from '../../lib/icons'
import { colors, fonts, textAlpha } from '../../theme'
import { tap } from '../../ui/haptics'
import { Divider, IconBtn } from '../../ui/kit'
import { T } from '../../ui/Text'
import { useBig } from './controls'
import { useAnalytics } from './page'
import { Sheet } from './Sheet'
import { columnPaths, frameOf, hatch, linePath, sparkPaths } from './shapes'
import { readAloud, readingOf, toldOf, type Mark, type Readable } from './words'

export const RED = colors.red

interface ChartProps extends Readable {
  title: string
  note?: React.ReactNode
  actions?: React.ReactNode
  /** Each column's short name, for the axis. */
  axis: string[]
  /** What each column is, whatever it is called: the one in hand stays in hand while the names change. */
  keys: string[]
  /** The column in hand before one is chosen. */
  first: number
  /** The column still filling up. */
  running?: number | null
  height?: number
  most?: number
  /** Under the chart, for the column in hand. */
  footer?: (i: number) => React.ReactNode
}

/** The figure in hand: its day, and every mark by name, which is the chart's key too. */
function InHand({ chart, i }: { chart: Readable; i: number }) {
  const big = useBig()
  const { name, none, marks, all } = readingOf(chart, i)
  if (marks.length < 2) return <View style={{ gap: 1 }}>
    <T size={13} color={textAlpha(72)}>{name}</T>
    <T size={17} weight={600} style={st.number}>{none ? 'Not recorded' : marks[0]?.text}</T>
  </View>
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12 }}>
      <T size={14} color={textAlpha(72)}>{name}</T>
      <T size={14} weight={600} style={st.number}>{none ? 'Not recorded' : all ? `${all} in all` : ''}</T>
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 }}>
      {marks.map((m) => <View key={m.id} style={[st.key, { width: big ? '100%' : '46%' }]}>
        <Swatch color={m.color} />
        <T size={13} style={{ flex: 1 }}>{m.label}</T>
        <T size={13} weight={600} style={st.number}>{none ? '–' : m.text}</T>
      </View>)}
    </View>
  </View>
}

export const Swatch = ({ color }: { color: string }) => <View style={{ width: 9, height: 9, marginTop: 5, borderRadius: 2.5, backgroundColor: color }} />

/** A chart's title with its table button; the chart, its key and whatever is under it. */
export function Framed({ title, note, actions, table, children }: { title: string; note?: React.ReactNode; actions?: React.ReactNode; table: React.ReactNode; children: React.ReactNode }) {
  const [listing, list] = useState(false)
  return <View style={{ gap: 10 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <T accessibilityRole="header" size={15} weight={600} style={{ flex: 1 }}>{title}</T>
      <IconBtn icon={TableCellsIcon} size={19} box={44} label={`${title}: show as a list`} onPress={() => list(true)} style={{ marginVertical: -8, marginRight: -10 }} />
    </View>
    {!!note && <T size={13} color={textAlpha(72)}>{note}</T>}
    {actions}
    {children}
    {listing && <Sheet title={title} close={() => list(false)} fill>{table}</Sheet>}
  </View>
}

function Chart({ title, note, actions, axis, keys, first, running = null, height = 168, most, footer, ...chart }: ChartProps) {
  const { width: screen, fontScale } = useWindowDimensions()
  const [width, resize] = useState(screen - 36)
  const [held, hold] = useState<string | null>(null)
  const count = keys.length
  const own = held === null ? -1 : keys.indexOf(held)
  const i = own < 0 ? Math.min(first, count - 1) : own
  const letter = 11 * Math.min(1.5, Math.max(1, fontScale))
  const tall = height + (letter - 11) * 4
  const { marks, unit, stacked, unrecorded = [] } = chart
  const frame = frameOf({ marks, unit, stacked, most, count, width, height: tall, letter })
  // The gesture is made once and reads the chart as it is now.
  const live = useRef({ frame, keys, i })
  live.current = { frame, keys, i }
  const gesture = useMemo(() => {
    const pick = (x: number) => {
      const { frame: { gutter, step }, keys: all, i: before } = live.current
      const to = Math.min(all.length - 1, Math.max(0, Math.floor((x - gutter) / step)))
      if (to !== before) { tap(); hold(all[to]) }
    }
    const pan = Gesture.Pan().runOnJS(true).maxPointers(1).activateAfterLongPress(220).onStart((e) => { tap(); pick(e.x) }).onUpdate((e) => pick(e.x))
    return Gesture.Race(pan, Gesture.Tap().runOnJS(true).maxDuration(250).onEnd((e, ok) => { if (ok) pick(e.x) }))
  }, [])
  const walk = (by: number) => hold(keys[Math.min(count - 1, Math.max(0, i + by))])
  return <Framed title={title} note={note} actions={actions} table={<Figures chart={chart} keys={keys} />}>
    <View accessible accessibilityRole="adjustable" accessibilityLabel={title} accessibilityValue={{ text: readAloud(chart, i) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]} onAccessibilityAction={(e) => walk(e.nativeEvent.actionName === 'increment' ? 1 : -1)} style={{ gap: 10 }}>
      <InHand chart={chart} i={i} />
      <GestureDetector gesture={gesture}>
        <View collapsable={false} style={{ height: tall }} onLayout={(e) => resize(e.nativeEvent.layout.width)}>
          <Svg width={width} height={tall}>
            {frame.ticks.map((t) => <G key={t.at}>
              <Rule x1={frame.gutter} x2={width} y1={t.at} y2={t.at} stroke={textAlpha(t.base ? 26 : 10)} strokeWidth={1} />
              <SvgText x={frame.gutter - 7} y={t.at + letter * .35} textAnchor="end" fontSize={letter} fontFamily={fonts[400]} fill={colors.muted}>{t.text}</SvgText>
            </G>)}
            <Path d={stretches(unrecorded).map(([a, b]) => hatch(frame.gutter + a * frame.step, frame.gutter + (b + 1) * frame.step, frame.top, frame.bottom)).join('')} stroke={textAlpha(16)} strokeWidth={1} />
            <Rect x={frame.gutter + i * frame.step} width={frame.step} y={frame.top} height={frame.bottom - frame.top} fill={textAlpha(12)} />
            {stacked
              ? columnPaths(marks, frame, running).map((p) => <G key={p.id}>{!!p.d && <Path d={p.d} fill={p.color} />}{!!p.running && <Path d={p.running} fill={p.color} opacity={.6} />}</G>)
              : marks.map((m) => { const line = linePath(m.values, frame); return <G key={m.id}>
                <Path d={line.d} stroke={m.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" fill="none" />
                {[...line.alone.filter((n) => n !== i), ...(m.values[i] === null ? [] : [i])].map((n) => <Circle key={n} cx={frame.x(n)} cy={frame.y(m.values[n]!)} r={4} fill={m.color} stroke={colors.bg} strokeWidth={1.5} />)}
              </G> })}
            {labelled(fitting(count, frame.step, Math.max(...axis.map((t) => t.length)) * letter * .82 + 12).map((n) => ({ i: n, at: frame.x(n), half: axis[n].length * letter * .29 })), frame.gutter, width).map(({ i: n, x, anchor }) =>
              <SvgText key={n} x={x} y={tall - 3} textAnchor={anchor} fontSize={letter} fontFamily={fonts[400]} fill={colors.muted}>{axis[n]}</SvgText>)}
          </Svg>
        </View>
      </GestureDetector>
    </View>
    {footer?.(i)}
  </Framed>
}

/** Every column written out: days newest first, hours in their order. */
function Figures({ chart, keys }: { chart: Readable; keys: string[] }) {
  const hours = keys[0] === HOURS[0]
  const order = keys.map((_, n) => hours ? n : keys.length - 1 - n)
  return <FlatList data={order} keyExtractor={(n) => keys[n]} contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 48 }} ItemSeparatorComponent={Divider} renderItem={({ item: n }) => {
    const { name, none, marks, all } = readingOf(chart, n)
    return <View accessible accessibilityLabel={readAloud(chart, n)} style={{ paddingVertical: 11, gap: 5 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12 }}>
        <T weight={500}>{name}</T>
        <T weight={600} style={st.number}>{none ? 'Not recorded' : marks.length < 2 ? marks[0]?.text : all ?? ''}</T>
      </View>
      {!none && marks.length > 1 && toldOf(chart, n).map((m) => <View key={m.id} style={st.key}>
        <Swatch color={m.color} /><T size={13} style={{ flex: 1 }}>{m.label}</T><T size={13} style={st.number}>{m.text}</T>
      </View>)}
    </View>
  }} />
}

/** Lines by the day. A day not recorded is hatched and says so; one with nothing on it is empty. */
export function DayChart({ report, title, lines, hues, unit, kind = 'columns', note, actions, height, most, none = 'Not recorded', footer }: {
  report: Report
  title: string
  lines: Line[]
  hues?: ReadonlyMap<string, string>
  unit?: string
  kind?: 'columns' | 'lines'
  note?: React.ReactNode
  actions?: React.ReactNode
  height?: number
  most?: number
  /** What an empty value means on a day that was recorded: an average of nothing is not a gap. */
  none?: string | ((today: boolean) => string)
  footer?: (day: string) => React.ReactNode
}) {
  const { today } = useAnalytics()
  const { dates } = report
  const running = report.range.partial ? dates.length - 1 : null
  const marks: Mark[] = lines.map((l) => ({ id: l.id, label: l.label, color: hues?.get(l.id) ?? (l.id === 'rest' ? REST_HUE : colors.accent), values: l.values ?? dates.map(() => null) }))
  const emptyAt = (id: string, i: number) => {
    const line = lines.find((l) => l.id === id)!
    return !recordedOn(report, dates[i], line.since) ? 'Not recorded' : typeof none === 'string' ? none : none(i === running)
  }
  return <Chart title={title} note={note} actions={actions} height={height} most={most} marks={marks} unit={unit ?? lines[0]?.unit ?? ''} stacked={kind === 'columns'} running={running}
    names={dates.map((d, i) => longDayLabel(d, today) + (i === running ? ', so far' : ''))} axis={dates.map((d) => dayLabel(d, today).replace(/, \d+$/, ''))} keys={dates} first={dates.length - 1}
    empty={(m, i) => emptyAt(m.id, i)} unrecorded={dates.map((_, i) => marks.every((m) => m.values[i] === null && emptyAt(m.id, i) === 'Not recorded'))}
    footer={footer && ((i) => footer(dates[i]))} />
}

/** The whole range folded onto one day; its busiest hour is the one in hand. */
export const HourChart = ({ title, hours, unit, note }: { title: string; hours: number[]; unit: string; note?: string }) =>
  <Chart title={title} note={note} height={130} unit={unit} stacked marks={[{ id: 'hours', label: unit, color: colors.accent, values: hours }]}
    names={HOURS.map((_, i) => hourSpan(i))} axis={HOURS} keys={HOURS} first={hours.indexOf(Math.max(...hours))} empty={() => 'None'} />

/** A line's days in the width of a row: which ones, not how many. Days not recorded have no baseline. */
export function Spark({ report, line, color = colors.accent, most, full }: { report: Report; line: Line; color?: string; most?: number; /** At or over this the day is marked. */ full?: number }) {
  const values = line.values ?? []
  if (values.length < 2) return null
  const paths = sparkPaths(values, (i) => recordedOn(report, report.dates[i], line.since), { most, full })
  return <Svg width="100%" height={20} viewBox={`0 0 ${values.length} 20`} preserveAspectRatio="none">
    <Path d={paths.base} fill={textAlpha(22)} /><Path d={paths.bars} fill={color} /><Path d={paths.full} fill={RED} />
  </Svg>
}

const st = StyleSheet.create({
  key: { flexDirection: 'row', alignItems: 'flex-start', gap: 7 },
  number: { fontVariant: ['tabular-nums'] },
})
