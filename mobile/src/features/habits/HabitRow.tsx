// One habit on the Habits page (#180). The row is today: name, streak, the last
// seven days, and the big check under the thumb. Tapping the row opens its history
// in place (stats, the year grid, the number chart); long-press is the menu. This
// replaces the old page's two lists (a check-in card, then a history card per habit
// further down) with one.
//
// A group (a habit with sub-habits, lib/habits/groups.ts) is one card holding its
// sub-habits' rows, indented along a line in its colour: its own check is a pie of
// them done and marks them all; each sub-habit's row works as any other.
import React, { useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated'
import { colors, alpha } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Press } from '../../ui/kit'
import {
  Hi, ChatBubbleLeftEllipsisIcon, ChatBubbleLeftRightIcon, ChevronDownIcon, FireIcon, MoonIcon, PencilSquareIcon, SunIcon, UserGroupIcon,
} from '../../lib/icons'
import {
  CADENCE_NOUN, LEVEL_MIX, bestStreakOf, dayLabel, mixHex, periodLabel, periodTotal, recentDays, streakOf, toDate, totalFor, wholeDays,
  type Entries, type Habit,
} from './logic'
import { HabitMetricInput, QuotaDots, Stepper } from './parts'
import { CheckFace, CHECK, GroupCheck, HabitCheck } from './Check'
import { useCalm } from './motion'
import { LinkedAppButton } from './LinkedApp'
import HabitGrid from './HabitGrid'
import { HabitMetricSection } from './MetricChart'
import { useHabitShares } from './store'
import { friendMarks, friendProgress, type FriendProgress } from '../../lib/habits/shares'


/** What a group's card draws besides its own line. */
export interface GroupInfo {
  /** Sub-habits done on the day being answered, of how many. */
  done: number
  total: number
  /** What its check does, in words (groups.ts groupWords). */
  action: string
  /** Its check is waiting on the bridge. */
  busy: boolean
  onLog: () => void
  /** The sub-habits' rows. */
  children: React.ReactNode
  /** The undo line after its check was used, drawn under the sub-habits. */
  undo?: React.ReactNode
}

/** A sub-habit's row is drawn a little smaller, inside its group's card. */
const NESTED_CHECK = 42

export interface HabitRowProps {
  habit: Habit
  /** The entries with in-flight taps and groups folded in (foldGroups). */
  entries: Entries
  /** The check-in day the row is answering for. */
  date: string
  today: string
  expanded: boolean
  /** The number box is waiting on the bridge. */
  busy: boolean
  onToggle: (habit: Habit) => void
  onLog: (habit: Habit, delta: number) => void
  onValue: (habit: Habit, value: number | null) => void
  onNote: (habit: Habit) => void
  onEdit: (habit: Habit) => void
  onMore: (habit: Habit) => void
  onChat: (habit: Habit) => void
  onPickDay: (habit: Habit, date: string) => void
  onPickPeriod: (habit: Habit, period: { start: string; end: string; title: string }) => void
  /** A sub-habit's row inside its group's card. */
  nested?: boolean
  /** Set for a group. */
  group?: GroupInfo
}

function WhenMark({ habit }: { habit: Habit }) {
  if (habit.when !== 'morning' && habit.when !== 'night') return null
  const night = habit.when === 'night'
  return (
    <View>
      <Hi icon={night ? MoonIcon : SunIcon} size={13} color={colors.muted} />
    </View>
  )
}

/** The flame and its count, brighter once it is a week or more. */
export function StreakChip({ habit, streak }: { habit: Habit; streak: number }) {
  if (streak < 2) return null
  const proud = habit.cadence === 'daily' ? streak >= 7 : streak >= 3
  return (
    <View
      style={[s.streak, proud && { backgroundColor: alpha(colors.amber, 0.14), borderColor: alpha(colors.amber, 0.4) }]}
    >
      <Hi icon={FireIcon} size={12} color={colors.amber} />
      <T size={12} weight={700} color={colors.amber} style={{ fontVariant: ['tabular-nums'] }}>
        {streak}{habit.cadence === 'daily' ? '' : habit.cadence === 'weekly' ? ' wk' : ' mo'}
      </T>
    </View>
  )
}

/** The last seven days, ending on the check-in day: a glance, not a control. */
function WeekStrip({ habit, entries, date }: { habit: Habit; entries: Entries; date: string }) {
  const days = useMemo(() => recentDays(habit, entries, date), [habit, entries, date])
  return (
    <View style={s.strip}>
      {days.map((d, i) => {
        const last = i === days.length - 1
        return (
          <View key={d.date} style={s.stripDay}>
            <View
              style={[
                s.stripDot,
                d.level ? { backgroundColor: mixHex(habit.color, colors.bg3, LEVEL_MIX[d.level]), borderColor: 'transparent' } : null,
                d.skipped && s.stripSkipped,
                last && { borderColor: d.level ? colors.text : textOn(habit.color) },
              ]}
            />
            <T size={10} lineHeight={12} maxFontSizeMultiplier={1.2} color={last ? colors.text : colors.muted} weight={last ? 600 : 400}>{d.letter}</T>
          </View>
        )
      })}
    </View>
  )
}
const textOn = (color: string) => mixHex(color, colors.text, 50)

function Stat({ value, label, accent }: { value: string; label: string; accent?: string }) {
  return (
    <View style={s.stat}>
      <T size={22} weight={700} color={accent ?? colors.text} style={{ fontVariant: ['tabular-nums'] }}>{value}</T>
      <T size={12} muted numberOfLines={1}>{label}</T>
    </View>
  )
}

/** A group's streaks and totals count whole days only (wholeDays); anything else its own. */
function counted(habit: Habit, entries: Entries, group: boolean): { shape: Habit; entries: Entries } {
  return group ? { shape: { ...habit, target: 1 }, entries: wholeDays(habit, entries) } : { shape: habit, entries }
}

const FCELL = 22
const FGAP = 4

/** One of a friend's days in words: for a square's label and the picked-day line. */
function friendDayWords(habit: Habit, d: FriendProgress['days'][number]): string {
  const state = d.level >= 4 ? 'done' : d.count > 0 ? `${d.count} of ${habit.target}` : 'not marked'
  return `${dayLabel(d.date)}: ${state}${d.note ? `. “${d.note}”` : ''}`
}

/**
 * A friend's history on a shared habit, under the owner's own (lib/habits/shares.ts
 * friendProgress; the web's FriendHistory in HabitsView.tsx): their streak, ten weeks
 * of days and their notes, so the owner never needs their link. Read only.
 */
function FriendHistory({ habit, friend, today }: { habit: Habit; friend: FriendProgress; today: string }) {
  const [picked, setPicked] = useState<string | null>(null)
  const day = picked ? friend.days.find((d) => d.date === picked) : undefined
  const daily = habit.cadence === 'daily'
  const weeks: FriendProgress['days'][] = []
  for (let i = 0; i < friend.days.length; i += 7) weeks.push(friend.days.slice(i, i + 7))
  const seen = friend.lastSeenAt
    ? `opened ${new Date(friend.lastSeenAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}`
    : 'hasn’t opened the link yet'
  return (
    <View style={s.friendHist} accessibilityLabel={`${friend.name}’s progress`}>
      <View style={s.friendHead}>
        <Hi icon={UserGroupIcon} size={14} color={habit.color} />
        <T size={14} weight={600}>{friend.name}</T>
        <T size={12} muted numberOfLines={1} style={{ flexShrink: 1 }}>{seen}</T>
      </View>
      <View style={[s.stats, { marginBottom: 10 }]}>
        {daily && <Stat value={String(friend.streak)} label="day streak" accent={friend.streak > 1 ? colors.amber : undefined} />}
        {daily && <Stat value={String(friend.best)} label="best streak" />}
        <Stat value={`${friend.recent}/30`} label="last 30 days" />
      </View>
      <View style={{ flexDirection: 'row', gap: FGAP }}>
        {weeks.map((week) => (
          <View key={week[0].date} style={{ gap: FGAP }}>
            {week.map((d) => {
              if (d.future) return <View key={d.date} style={{ width: FCELL, height: FCELL }} />
              const on = picked === d.date
              return (
                <Press
                  key={d.date}
                  onPress={() => setPicked((p) => (p === d.date ? null : d.date))}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${friend.name}, ${friendDayWords(habit, d)}`}
                  style={[
                    s.fcell,
                    d.level ? { backgroundColor: mixHex(habit.color, colors.bg3, LEVEL_MIX[d.level]), borderColor: 'transparent' } : null,
                    d.date === today && { borderColor: colors.text },
                    on && { borderColor: colors.text, borderWidth: 2 },
                  ]}
                >
                  {d.note ? <View style={[s.fnoteDot, { backgroundColor: d.level ? colors.bg : colors.muted }]} /> : null}
                </Press>
              )
            })}
          </View>
        ))}
      </View>
      {day && <T size={13} style={{ marginTop: 8 }}>{friendDayWords(habit, day)}</T>}
      {friend.notes.length > 0 ? (
        <View style={{ marginTop: 10, gap: 6 }} accessibilityLabel={`${friend.name}’s notes`}>
          {friend.notes.slice(0, 5).map((n) => (
            <View key={n.date} style={{ flexDirection: 'row', gap: 8 }}>
              <T size={13} muted style={{ width: 92, fontVariant: ['tabular-nums'] }}>
                {toDate(n.date).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
              </T>
              <T size={13} style={{ flex: 1 }}>{n.note}</T>
            </View>
          ))}
        </View>
      ) : (
        <T size={12.5} muted style={{ marginTop: 8 }}>No notes from {friend.name} yet.</T>
      )}
    </View>
  )
}

function History({ habit, entries, today, group, onEdit, onChat, onPickDay, onPickPeriod }: Pick<HabitRowProps,
  'habit' | 'entries' | 'today' | 'onEdit' | 'onChat' | 'onPickDay' | 'onPickPeriod'> & { group: boolean }) {
  const shares = useHabitShares()
  const friends = group ? [] : friendProgress(shares, habit, today)
  const whole = counted(habit, entries, group)
  const streak = streakOf(whole.shape, whole.entries, today)
  const best = bestStreakOf(whole.shape, whole.entries, today)
  const unit = CADENCE_NOUN[habit.cadence]
  const calm = useCalm()
  return (
    <Animated.View entering={calm ? undefined : FadeIn.duration(200)} exiting={calm ? undefined : FadeOut.duration(120)} style={s.history}>
      <View style={s.stats}>
        <Stat value={String(streak)} label={`${unit} streak`} accent={streak > 1 ? colors.amber : undefined} />
        <Stat value={String(best)} label="best streak" />
        <Stat value={String(totalFor(whole.shape, whole.entries))} label={group ? 'full days' : 'past year'} />
      </View>
      {habit.cadence !== 'daily' && (
        <View style={{ marginBottom: 10 }}><QuotaDots habit={habit} count={periodTotal(habit, entries, today)} /></View>
      )}
      <HabitGrid
        habit={habit}
        entries={entries}
        today={today}
        onPick={(date) => onPickDay(habit, date)}
        onPickPeriod={(period) => onPickPeriod(habit, period)}
      />
      {group && <T size={12.5} muted style={{ marginTop: 8 }}>Pick a day to answer its sub-habits for that day.</T>}
      {habit.metric && <HabitMetricSection habit={habit} entries={entries} today={today} />}
      {friends.map((f) => <FriendHistory key={f.id} habit={habit} friend={f} today={today} />)}
      <View style={s.historyActions}>
        <Btn compact icon={PencilSquareIcon} title={group ? 'Edit group' : 'Edit habit'} onPress={() => onEdit(habit)} style={s.historyBtn} />
        <Btn compact icon={ChatBubbleLeftRightIcon} title="Chat about it" onPress={() => onChat(habit)} style={s.historyBtn} />
      </View>
    </Animated.View>
  )
}

export default function HabitRow(props: HabitRowProps) {
  const { habit, entries, date, today, expanded, busy, nested, group, onToggle, onLog, onValue, onNote, onMore } = props
  const entry = entries[date]?.[habit.id]
  const count = entry?.count || 0
  const periodCount = periodTotal(habit, entries, date)
  const whole = counted(habit, entries, Boolean(group))
  const streak = streakOf(whole.shape, whole.entries, today)
  const multi = !group && habit.cadence === 'daily' && habit.target > 1
  const sub = (!group && entry?.note) || habit.description
  const finished = group
    ? group.done >= group.total
    : habit.cadence === 'daily' ? count >= Math.max(1, habit.target) : periodCount >= Math.max(1, habit.target)
  const calm = useCalm()
  // A number box beside the row's other controls leaves the name no room on a
  // phone, so a habit with one puts its controls on a line of their own.
  const crowded = Boolean(habit.metric) && !group
  // A group's strip shades partial days; only full ones count as done.
  const recent = recentDays(habit, entries, date).filter((d) => d.level >= (group ? 4 : 1)).length
  const unit = CADENCE_NOUN[habit.cadence]
  // The friends it is shared with, lit once each is done for the day (lib/habits/shares.ts).
  const shares = useHabitShares()
  const friends = group ? [] : friendMarks(shares, habit, date, today)
  // The row is one VoiceOver element, so it says everything its pieces show.
  const spoken = [
    habit.name,
    group ? `a group of ${group.total}, ${group.done} done` : '',
    habit.when === 'night' ? 'a night habit, logged the next morning' : habit.when === 'morning' ? 'a morning habit' : '',
    sub,
    streak > 1 ? `${streak}-${unit} streak` : '',
    !group && habit.cadence !== 'daily' ? `${periodCount} of ${habit.target} ${periodLabel(habit.cadence)}` : '',
    `done ${recent} of the last 7 days`,
    ...friends.map((f) => `${f.name} ${f.done ? 'done' : 'not done yet'}${f.note ? `, note: ${f.note}` : ''}`),
  ].filter(Boolean).join(', ')

  const checkSize = nested ? NESTED_CHECK : CHECK
  let control: React.ReactNode
  if (group) {
    control = <GroupCheck habit={habit} done={group.done} total={group.total} action={group.action} disabled={group.busy} onLog={group.onLog} />
  } else if (habit.linkedApp) {
    // An app fills this one in: the same face, filling as it does, but not a
    // button; the link beside it goes to the app.
    control = (
      <View style={s.linked}>
        <LinkedAppButton habit={habit} compact />
        <View accessible accessibilityRole="image" accessibilityLabel={`${habit.name}: ${count > 0 ? 'done' : 'not yet'}, filled in by its app`} style={{ width: checkSize, height: checkSize }}>
          <CheckFace habit={habit} count={count} periodCount={periodCount} size={checkSize} />
        </View>
      </View>
    )
  } else if (multi) {
    control = (
      <Stepper
        size={nested ? 40 : 44} count={count} target={habit.target} color={habit.color}
        onStep={(d) => onLog(habit, d)}
        labelLess={`Undo one ${habit.name}`} labelMore={`Log one ${habit.name}`}
      />
    )
  } else {
    control = <HabitCheck habit={habit} count={count} periodCount={periodCount} onLog={onLog} size={checkSize} />
  }

  const controls = (
    <>
      {habit.metric && <HabitMetricInput habit={habit} entry={entry} busy={busy} onValue={onValue} />}
      {!habit.linkedApp && !group && (
        <Press
          haptic
          onPress={() => onNote(habit)}
          hitSlop={6}
          accessibilityLabel={entry?.note ? `Note: ${entry.note}` : `Add a note to ${habit.name}`}
          style={s.noteBtn}
        >
          <Hi icon={ChatBubbleLeftEllipsisIcon} size={18} color={entry?.note ? colors.accent : colors.muted} />
        </Press>
      )}
      {control}
    </>
  )

  return (
    <Animated.View
      layout={calm ? undefined : LinearTransition.duration(220)}
      style={nested ? s.nested : [s.card, finished && { borderColor: alpha(habit.color, 0.35) }, group && { paddingBottom: 6 }]}
    >
      <View style={s.row}>
        <Press
          onPress={() => onToggle(habit)}
          onLongPress={() => onMore(habit)}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={spoken}
          accessibilityHint={expanded ? 'Hides its history' : 'Shows its history. Long-press for more.'}
          style={s.main}
        >
          <View style={s.titleLine}>
            <View style={[s.dot, { backgroundColor: habit.color }]} />
            <T size={nested ? 15 : 16} weight={nested ? 500 : 600} numberOfLines={2} style={{ flexShrink: 1 }}>{habit.name}</T>
            <WhenMark habit={habit} />
            <StreakChip habit={habit} streak={streak} />
            {group && (
              <T size={12} weight={600} muted style={{ fontVariant: ['tabular-nums'] }}>{group.done}/{group.total}</T>
            )}
            {!group && habit.cadence !== 'daily' && <QuotaDots habit={habit} count={periodCount} compact />}
            <View style={{ flex: 1 }} />
            <View style={[s.chev, expanded && { transform: [{ rotate: '180deg' }] }]}>
              <Hi icon={ChevronDownIcon} size={14} color={colors.muted} />
            </View>
          </View>
          {sub ? <T size={12.5} muted numberOfLines={1} style={{ marginLeft: 18 }}>{sub}</T> : null}
          {friends.filter((f) => f.note).map((f) => (
            <T key={f.id} size={12.5} muted numberOfLines={2} style={{ marginLeft: 18 }}>
              <T size={12.5} weight={600}>{f.name}:</T> {f.note}
            </T>
          ))}
          <View style={s.stripLine}>
            <WeekStrip habit={habit} entries={entries} date={date} />
            {friends.map((f) => (
              <View key={f.id} style={[s.friend, f.done && { borderColor: alpha(habit.color, 0.45), backgroundColor: alpha(habit.color, 0.12) }]}>
                <T size={11.5} weight={600} numberOfLines={1} color={f.done ? habit.color : colors.muted}>{f.name}{f.done ? ' ✓' : ''}</T>
              </View>
            ))}
          </View>
        </Press>
        {!crowded && controls}
      </View>
      {crowded && (
        <View style={s.controlsLine}>
          {/* Names the number box, which has the line to itself. */}
          <T size={13} muted numberOfLines={1} style={{ flex: 1, marginLeft: 18 }} importantForAccessibility="no" accessibilityElementsHidden>
            {habit.metric!.label}{habit.metric!.unit ? ` (${habit.metric!.unit})` : ''}
          </T>
          {controls}
        </View>
      )}
      {group && (
        <View
          accessibilityLabel={`${habit.name}: sub-habits`}
          style={[s.subs, { borderLeftColor: mixHex(habit.color, colors.line, 35) }]}
        >
          {group.children}
        </View>
      )}
      {group?.undo ? <View style={{ marginTop: 8 }}>{group.undo}</View> : null}
      {expanded && <History {...props} group={Boolean(group)} />}
    </Animated.View>
  )
}

const s = StyleSheet.create({
  card: {
    backgroundColor: colors.bg2, borderWidth: 1, borderColor: colors.line, borderRadius: 14,
    paddingVertical: 12, paddingLeft: 14, paddingRight: 12,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  main: { flex: 1, minWidth: 0, gap: 4, alignSelf: 'stretch', justifyContent: 'center' },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 3 },
  streak: {
    flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, paddingVertical: 1,
    borderRadius: 999, borderWidth: 1, borderColor: 'transparent',
  },
  stripLine: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4, marginLeft: 18 },
  strip: { flexDirection: 'row', gap: 5 },
  stripDay: { alignItems: 'center', gap: 3 },
  friend: { paddingHorizontal: 7, paddingVertical: 1, borderRadius: 999, borderWidth: 1, borderColor: colors.line, maxWidth: 110 },
  stripDot: { width: 12, height: 12, borderRadius: 3, backgroundColor: colors.bg3, borderWidth: 1, borderColor: alpha('#ffffff', 0.14) },
  stripSkipped: { borderStyle: 'dashed', borderColor: colors.muted },
  chev: { width: 18, alignItems: 'center' },
  nested: { paddingVertical: 8, paddingLeft: 12 },
  subs: { marginTop: 10, marginLeft: 4, borderLeftWidth: 2 },
  controlsLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 8 },
  noteBtn: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  linked: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  history: { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.line, marginRight: 2 },
  stats: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  stat: { flex: 1, backgroundColor: colors.bg, borderRadius: 10, borderWidth: 1, borderColor: colors.line, paddingVertical: 10, paddingHorizontal: 10, gap: 2 },
  historyActions: { flexDirection: 'row', gap: 8, marginTop: 14, flexWrap: 'wrap' },
  historyBtn: { minHeight: 44 },
  friendHist: { marginTop: 18, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.line, borderStyle: 'dashed' },
  friendHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  fcell: { width: FCELL, height: FCELL, borderRadius: 4, backgroundColor: colors.bg3, borderWidth: 1, borderColor: alpha('#ffffff', 0.04) },
  fnoteDot: { position: 'absolute', top: 3, right: 3, width: 4, height: 4, borderRadius: 2 },
})
