// The pieces a report is made of, in every state an answer can be in.
import React, { createContext, useContext, useState } from 'react'
import { StyleSheet, View, useWindowDimensions } from 'react-native'
import { addDays, dayLabel, MAX_DAYS, spanLabel } from '../../lib/analytics/range'
import { amount, comparison, inDays, missing, noteOf, recordedOn, standing, unanswered, type Line, type Report } from '../../lib/analytics/report'
import { ArrowPathIcon, ChevronRightIcon, Hi, WarnIcon } from '../../lib/icons'
import { colors, textAlpha } from '../../theme'
import { Btn, Press, Spinner } from '../../ui/kit'
import { T } from '../../ui/Text'
import { Swatch } from './Chart'
import { useBig } from './controls'
import { useAnalytics, type Loaded } from './page'
import { roomOf } from './shapes'
import { Sheet } from './Sheet'
import { moveOf, spoken } from './words'

export const Title = ({ children, size = 15 }: { children: React.ReactNode; size?: number }) => <T accessibilityRole="header" size={size} weight={600}>{children}</T>
export const Quiet = ({ children }: { children: React.ReactNode }) => <T size={13} color={textAlpha(72)}>{children}</T>

/** A warning, and what can be done about it. */
export function Warning({ children, retry, loading }: { children: React.ReactNode; retry: () => void; loading?: boolean }) {
  return <View accessibilityRole="alert" style={{ gap: 8 }}>
    <View style={{ flexDirection: 'row', gap: 8 }}><View style={{ paddingTop: 2 }}><WarnIcon /></View><T size={13} style={{ flex: 1 }}>{children}</T></View>
    <Again retry={retry} loading={loading} />
  </View>
}
const Again = ({ retry, loading }: { retry: () => void; loading?: boolean }) => <Btn compact title="Try again" icon={ArrowPathIcon} loading={loading} onPress={retry} style={st.button} />

/** Why there is nothing to draw, and what to do about it. */
export function Note({ title, text, warn, children }: { title?: string; text: string; warn?: boolean; children?: React.ReactNode }) {
  return <View accessibilityRole={warn ? 'alert' : undefined} style={{ gap: 6, paddingVertical: 6 }}>
    {!!title && <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>{warn && <WarnIcon size={15} />}<T weight={600} style={{ flex: 1 }}>{title}</T></View>}
    <T size={14} color={textAlpha(80)}>{text}</T>
    {children && <View style={{ paddingTop: 6 }}>{children}</View>}
  </View>
}

export const Failed = ({ what, retry }: { what: string; retry: () => void }) =>
  <Note warn title={`${what} didn’t load`} text="Totem couldn’t work these figures out. Check that it is running, then try again."><Again retry={retry} /></Note>

export interface FigureItem { label: string; line: Line; value?: string; note?: string }

/** The headline figures, each with how it moved. Its room for that is kept while comparing, so nothing moves when a day cannot be compared. */
export function Figures({ items }: { items: FigureItem[] }) {
  const { view } = useAnalytics()
  const big = useBig()
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 14 }}>
    {items.map(({ label, line, value = amount(line.total, line.unit), note }) => {
      const under = note ?? moveOf(line, { from: true })
      return <View key={label} accessible accessibilityLabel={spoken(`${label}: ${value === '–' ? 'not recorded' : value}`, under)} style={{ width: big ? '100%' : '46%', flexGrow: 1, gap: 1 }}>
        <T size={13} color={textAlpha(72)}>{label}</T>
        <T size={21} weight={600} style={st.number}>{value}</T>
        {(!!under || view.compare) && <T size={13} color={textAlpha(72)} style={st.number}>{under || ' '}</T>}
      </View>
    })}
  </View>
}

export interface RowItem {
  id: string
  label: string
  /** Real identifiers (a tool's name) are set as code, and wrap after an underscore. */
  code?: boolean
  color?: string
  note?: string
  value: string
  /** What the value is, for VoiceOver: "calls". */
  says?: string
  /** The line its change is told of. */
  line?: Line
  /** Said under it, in words: "3 failed, 1.2 s on average". */
  details?: string
  /** A bar's share of the longest, 0 to 1, or a small chart. */
  bar?: number
  mini?: React.ReactNode
  /** More about it, over the page. */
  sheet?: () => React.ReactNode
  /** Where it leads instead. */
  onPress?: () => void
}

/** A ranked list. A name is never cut: it wraps, and the figure stays beside or under it. */
export function Rows({ title, rows, first = 8, actions, empty }: { title?: string; rows: RowItem[]; first?: number; actions?: React.ReactNode; empty?: string }) {
  const [all, showAll] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const loosen = useContext(Loosen)
  const shown = all ? rows : rows.slice(0, first)
  const sheet = rows.find((r) => r.id === open)
  return <View style={{ gap: 4 }}>
    {!!title && <Title>{title}</Title>}
    {actions && <View style={{ paddingVertical: 6, gap: 8 }}>{actions}</View>}
    {rows.length ? shown.map((row, i) => <Row key={row.id} row={row} last={i === shown.length - 1} press={row.onPress ?? (row.sheet && (() => setOpen(row.id)))} />) : <Quiet>{empty ?? 'Nothing here.'}</Quiet>}
    {rows.length > first && <Btn compact title={all ? 'Show fewer' : `Show all ${rows.length}`} label={spoken(all ? 'Show fewer' : `Show all ${rows.length}`, title)} onPress={() => { loosen(); showAll(!all) }} style={st.button} />}
    {sheet?.sheet && <Sheet title={sheet.label} close={() => setOpen(null)}>{sheet.sheet()}</Sheet>}
  </View>
}

function Row({ row, last, press }: { row: RowItem; last: boolean; press?: () => void }) {
  const big = useBig()
  const move = row.line ? moveOf(row.line) : ''
  const label = spoken(row.label, row.note, `${row.value === '–' ? 'not recorded' : row.value}${row.says ? ` ${row.says}` : ''}`, move, row.details)
  const body = <>
    <View style={{ flexDirection: big ? 'column' : 'row', gap: big ? 2 : 12 }}>
      <View style={{ flexDirection: 'row', gap: 8, ...(big ? {} : { flex: 1 }) }}>
        {row.color && <Swatch color={row.color} />}
        <T size={14} mono={row.code} weight={row.code ? undefined : 500} style={{ flex: 1 }}>{row.code ? row.label.replace(/_+/g, '$&\u200b') : row.label}</T>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
        <T size={14} weight={600} style={st.number}>{row.value}</T>
        {press && <View style={{ paddingTop: 2 }}><Hi icon={ChevronRightIcon} size={15} color={colors.muted} /></View>}
      </View>
    </View>
    {!!(row.note || row.details || move) && <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: big ? 'flex-start' : 'space-between', columnGap: 12 }}>
      <T size={13} color={textAlpha(72)} style={{ flexShrink: 1 }}>{[row.note, row.details].filter(Boolean).join('. ')}</T>
      {!!move && <T size={13} color={textAlpha(72)} style={st.number}>{move}</T>}
    </View>}
    {row.mini ?? (row.bar !== undefined && <View style={st.track}><View style={{ height: 4, borderRadius: 2, width: `${Math.max(row.bar * 100, row.bar ? 1 : 0)}%`, backgroundColor: row.color ?? colors.accent }} /></View>)}
  </>
  const style = [st.row, !last && st.rule]
  return press ? <Press haptic accessibilityRole="button" accessibilityLabel={label} onPress={press} style={style}>{body}</Press>
    : <View accessible accessibilityLabel={label} style={style}>{body}</View>
}

/** Gives a report's kept room back, when what is in it was opened or closed by hand. */
export const Loosen = createContext<() => void>(() => {})

/**
 * The room a report has. It keeps the most it has needed, for a single day and for several apart,
 * so the reports under it stay where they are while it loads, when it comes up empty and from one
 * stretch of days to the next (roomOf in shapes.ts). `day` is what a finished day takes, given where
 * something is under it.
 */
export function Room({ name, guess, day, drawn, children }: { name: string; guess: number; day?: number; drawn: boolean; children: React.ReactNode }) {
  const { kept, range } = useAnalytics()
  const { width, fontScale } = useWindowDimensions()
  const one = range.days === 1
  const key = `room ${name} ${one} ${Math.round(width)} ${fontScale}`
  const [, look] = useState(0)
  const loosen = () => { kept.delete(key); look((n) => n + 1) }
  return <Loosen.Provider value={loosen}>
    <View style={{ minHeight: roomOf({ had: kept.get(key) as number | undefined, drawn, guess, day: one ? day : undefined, fontScale }) }}>
      <View onLayout={(e) => {
        const { height } = e.nativeEvent.layout
        if (drawn && height > ((kept.get(key) as number | undefined) ?? 0) + 1) { kept.set(key, height); look((n) => n + 1) }
      }}>{children}</View>
    </View>
  </Loosen.Provider>
}

interface PanelProps {
  state: Loaded
  /** What the report counts, in the middle of a sentence: "tool calls". */
  what: string
  /** How there comes to be something. */
  never: string
  /** What to press for that. */
  start?: { title: string; onPress: () => void }
  /** Said in place of nothing having happened. */
  nothing?: string
  /** The lines that make it empty when all are 0; default: every series. */
  lines?: (report: Report) => Line[]
  /** Whether to say what the changes are measured against. */
  compare?: boolean
  children: (report: Report) => React.ReactNode
}

function Nothing({ what, report, state, never, start, nothing }: PanelProps & { report: Report }) {
  const { today, setView, view } = useAnalytics()
  const { since, until } = report.coverage
  const kind = standing(report)
  const when = inDays(report.range, today)
  const gaps = missing(report, today)
  const some = report.dates.some((day) => recordedOn(report, day))
  const upper = `${what[0].toUpperCase()}${what.slice(1)}`
  // Not a quiet stretch of days: one nobody answered for.
  if (unanswered(report) && (report.breakdowns.partial === true || ((!since || report.range.to >= since) && (!some || gaps.length)))) {
    return <Note warn title={some ? `Not all ${what} loaded` : `${upper} didn’t load`}
      text={`${unanswered(report)}${some && !report.breakdowns.partial ? ` ${gaps.join(' ')} ${nothing ? `On the other days, ${nothing[0].toLowerCase()}${nothing.slice(1)}` : 'There were none on the other days.'}` : ''}`}><Again retry={state.retry} loading={state.loading} /></Note>
  }
  if (kind === 'never') return <Note title={`No ${what} recorded yet`} text={never}>{start && <Btn title={start.title} onPress={start.onPress} style={st.button} />}</Note>
  if (kind === 'outside') {
    const before = !!since && report.range.to < since
    if (!before && !(until && report.range.from > until)) return <Note title={`Not recorded ${when}`} text={`There are records of ${what} from before and after them.`} />
    const day = before ? since! : until!
    // The same length of time, with the nearest records in it.
    const to = before ? [addDays(day, report.range.days - 1), today].sort()[0] : day
    const from = before ? day : addDays(day, 1 - Math.min(report.range.days, MAX_DAYS))
    return <Note title={`Not recorded ${when}`} text={before ? `Records of ${what} begin ${dayLabel(day, today)}.` : `The last record of ${what} is from ${dayLabel(day, today)}.`}>
      <Btn title={`Show ${spanLabel({ from, to }, today)}`} onPress={() => setView({ unit: 'custom', from, on: to, compare: view.compare })} style={st.button} /></Note>
  }
  if (gaps.length) return <Note title={`No ${what} on the days recorded`} text={[...gaps, nothing].filter(Boolean).join(' ')} />
  return <Note title={`No ${what} ${when}`} text={nothing ?? (report.range.days > 1 ? 'The days were recorded, and nothing happened on them.' : report.range.to === today ? 'Nothing has happened yet.' : 'The day was recorded, and nothing happened on it.')} />
}

/**
 * One report: its title, and its answer in whichever state that is in: loading, failed, never
 * recorded, recorded but not then, nothing in it, partly recorded, or drawn. What this bridge does
 * not have is not there at all.
 */
export function Part({ title, guess = 320, day, instead, ...panel }: PanelProps & {
  title?: string
  /** Its height before it has loaded, and on a finished day when another report is under it. */
  guess?: number
  day?: number
  /** In place of an answer that was not asked for. */
  instead?: React.ReactNode
}) {
  const { today, view, range } = useAnalytics()
  const { state, what, lines, compare = true, children } = panel
  if (state.absent) return null
  // One day is laid out in less room than many, so neither is drawn while the other loads.
  const report = state.report && (state.report.range.days === 1) === (range.days === 1) ? state.report : null
  const some = !!report && standing(report, lines?.(report)) === 'some'
  const gaps = report ? missing(report, today) : []
  const note = report ? noteOf(report, today) : ''
  const foot = some ? [report.insights[0]?.text, gaps.join(' '), compare && view.compare && comparison(report, today), note].filter((t): t is string => !!t) : []
  return <View style={{ gap: 14 }}>
    {!!title && <Title size={18}>{title}</Title>}
    <Room name={title ?? what} guess={report || state.failed ? 0 : guess} day={state.failed || (report && standing(report) === 'never') ? undefined : day} drawn={some && !instead}>
      {instead || (!report ? state.failed ? <Failed what={`${what[0].toUpperCase()}${what.slice(1)}`} retry={state.retry} /> : <Spinner label={`Loading ${what}…`} />
        : <View style={{ gap: 20, opacity: state.stale ? .5 : 1 }} accessibilityState={{ busy: state.stale }}>
          {state.failed && <Warning retry={state.retry}>These figures could not be refreshed.</Warning>}
          {some && !!unanswered(report) && <Warning retry={state.retry} loading={state.loading}>{unanswered(report)}</Warning>}
          {some ? children(report) : <Nothing {...panel} report={report} />}
          {foot.length > 0 && <View style={{ gap: 6 }}>{foot.map((text) => <Quiet key={text}>{text}</Quiet>)}</View>}
        </View>)}
    </Room>
  </View>
}

export const st = StyleSheet.create({
  number: { fontVariant: ['tabular-nums'] },
  button: { alignSelf: 'flex-start' },
  row: { minHeight: 44, paddingVertical: 10, gap: 6, justifyContent: 'center' },
  rule: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.bg3, overflow: 'hidden' },
})
