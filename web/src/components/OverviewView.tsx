import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isScopedMeter } from '../usagePools'
import {
  getTodos, getCalendar, getHabits, getJobs, getAssistantUsage, getProductivity, getInboxCount, getGoals, getAway,
  closeTodo, logHabit, AuthError,
} from '../api'
import { awayStatus, dayKey, upcomingAway, type AwaySpan } from '../away'
import AwayEditor from './AwayEditor'
import { useAiUsageLive } from '../useAiUsageLive'
import { OPEN_HABIT_CHECKIN } from './HabitCheckin'
import { CHECKIN_FROM_HOUR, checkinItems } from '../habitCheckin'
import { DayModal, GroupCheck, HabitCheckButton, HabitMetricInput, HabitMetricSection, QuotaDots, isSyncedSleep, type DaySave } from './HabitsView'
import { foldGroups, groupProgress, groupToggle, groupWords, habitTree, handLogged, rowDone as habitRowDone } from '../habits/groups'
import { networkText, send, setActive } from '../chat/store'
import { TI, ProviderLogo } from '../chat/ui'
import type { NavTarget } from '../router'
import { pushError, pushToast } from '../toast'
import {
  IconArrowUp, IconChevronRight, IconRefresh, IconCalendarEvent, IconChecklist, IconFlame, IconTarget,
  IconListCheck, IconBulb, IconMicrophone2, IconBrain, IconHistory, IconWand,
  IconAlertTriangle, IconMapPin, IconPlus, IconMinus, IconMessageCircle, IconCheck, IconBolt,
  IconPlane, IconBeach, IconLuggage,
} from './overview/icons'
import { clock, dueDiff, dueLabel, periodTotal, startOfDay, until } from './overview/time'
import './overview/overview.css'
import { useOwnerName } from '../useOwnerName'
import { NAV_ICONS } from '../navIcons'
import ChatAbout from '../chat/about/ChatAbout'
import { goalsContext, habitMetricContext, habitsContext, scheduleContext, systemContext, tasksContext, type ChatContext } from '../chat/about/context'

// Usage is its own Settings pane; a failing job opens the Totems page, where
// every job lives.
const USAGE_SECTION: NavTarget = { tab: 'settings', sub: 'usage' }
const JOBS_SECTION: NavTarget = { tab: 'totems' }

type Tabler = React.ComponentType<any>

// Everything Totem has, one tap away. A page that is also on the rail wears the
// rail's glyph (navIcons.tsx). Code, Brain, Logs and Studio are no longer
// in the side nav, so this row is the way in to them.
const APPS: { id: string; label: string; icon: Tabler; to: NavTarget }[] = [
  { id: 'todos', label: 'Tasks', icon: IconChecklist, to: { tab: 'productivity', app: 'todos' } },
  { id: 'calendar', label: 'Calendar', icon: IconCalendarEvent, to: { tab: 'productivity', app: 'calendar' } },
  { id: 'habits', label: 'Habits', icon: IconFlame, to: { tab: 'productivity', app: 'habits' } },
  { id: 'goals', label: 'Goals', icon: IconTarget, to: { tab: 'productivity', app: 'goals' } },
  { id: 'lists', label: 'Lists', icon: IconListCheck, to: { tab: 'productivity', app: 'lists' } },
  { id: 'recs', label: 'Recs', icon: IconBulb, to: { tab: 'productivity', app: 'recs' } },
  { id: 'journal', label: 'Journal', icon: IconMicrophone2, to: { tab: 'productivity', app: 'journal' } },
  { id: 'dev', label: 'Dev', icon: NAV_ICONS.dev, to: 'dev' },
  { id: 'brain', label: 'Brain', icon: IconBrain, to: 'brain' },
  { id: 'logs', label: 'Activity', icon: IconHistory, to: { tab: 'settings', sub: 'logs' } },
  { id: 'studio', label: 'Skills', icon: IconWand, to: { tab: 'settings', sub: 'skills' } },
  { id: 'settings', label: 'Settings', icon: NAV_ICONS.settings, to: 'settings' },
]

// Stored priority is 1..4 with 4 meaning P1.
const PRIORITY_CLASS: Record<number, string> = { 4: 'p1', 3: 'p2', 2: 'p3' }

// One tone per calendar account, by the order the accounts are configured in.
const ACCOUNT_TONE = ['', 'var(--accent-2)']

interface OverviewViewProps {
  onNavigate: (target: NavTarget) => void
  onAuthError: () => void
}

// ---------------------------------------------------------------------------
// Pieces

function Section({ title, meta, onOpen, openLabel = 'Open', className = '', about, children }: {
  title: string
  /** "Chat about this": what the card shows. */
  about?: () => ChatContext | null
  meta?: React.ReactNode
  onOpen?: () => void
  openLabel?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <section className={`ovx-card ${className}`.trim()}>
      <header className="ovx-card-head">
        <h2>{title}</h2>
        {meta != null && meta !== '' && <span className="ovx-card-meta">{meta}</span>}
        {about && <ChatAbout of={about} host=".ovx-card" />}
        {onOpen && (
          <button type="button" className="ovx-link" aria-label={`${openLabel} ${title}`} onClick={onOpen}>
            {openLabel}<TI icon={IconChevronRight} size={15} />
          </button>
        )}
      </header>
      {children}
    </section>
  )
}

const Quiet = ({ children }: { children: React.ReactNode }) => <div className="ovx-quiet">{children}</div>
const Failed = ({ msg }: { msg: string }) => (
  <div className="ovx-quiet ovx-failed"><TI icon={IconAlertTriangle} size={15} />{msg}</div>
)
const Loading = () => (
  <div className="ovx-skel" aria-label="Loading"><span /><span /><span /></div>
)

function AskBox({ onAsk }: { onAsk: (text: string) => void }) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const submit = () => {
    const t = text.trim()
    if (!t) return
    onAsk(t)
    setText('')
  }
  // Grow with the text, up to a few lines.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [text])
  return (
    <form className="ovx-ask" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <textarea
        ref={ref}
        rows={1}
        value={text}
        placeholder="Ask Totem anything"
        aria-label="Ask Totem"
        enterKeyHint="send"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
        }}
      />
      <button type="submit" className="ovx-ask-send" disabled={!text.trim()} aria-label="Send">
        <TI icon={IconArrowUp} size={18} stroke={2.25} />
      </button>
    </form>
  )
}

// One habit in the inline check-in: the same controls as the Habits tab.
function HabitRow({ habit, entry, count, periodCount, busy, nested, onLog, onValue, onNote }: {
  habit: any; entry: any; count: number; periodCount: number; busy: boolean
  /** A sub-habit, drawn under its group. */
  nested?: boolean
  onLog: (habit: any, delta: number) => void
  onValue: (habit: any, value: number | null) => void
  onNote: (habit: any) => void
}) {
  const done = periodCount >= habit.target
  return (
    <div className={`ovx-habit${done ? ' done' : ''}${nested ? ' nested' : ''}`}>
      <span className="ovx-habit-dot" style={{ background: habit.color }} />
      <div className="ovx-habit-main">
        <div className="ovx-habit-name">{habit.name}</div>
        {entry?.note && <div className="ovx-habit-note">{entry.note}</div>}
      </div>
      {habit.cadence !== 'daily' && <QuotaDots habit={habit} count={periodCount} compact />}
      {habit.metric && <HabitMetricInput habit={habit} entry={entry} busy={busy} onValue={onValue} />}
      {!habit.linkedApp && (
        <button
          type="button"
          className={`ovx-icon-btn${entry?.note ? ' on' : ''}`}
          title={entry?.note ? `Note: ${entry.note}` : 'Add a note'}
          aria-label={entry?.note ? `Edit note for ${habit.name}` : `Add a note to ${habit.name}`}
          onClick={() => onNote(habit)}
        >
          <TI icon={IconMessageCircle} size={17} />
        </button>
      )}
      {habit.cadence === 'daily' && habit.target > 1 && !habit.linkedApp ? (
        <div className="ovx-stepper">
          <button type="button" onClick={() => onLog(habit, -1)} disabled={busy || count <= 0} aria-label={`Undo one ${habit.name}`}>
            <TI icon={IconMinus} size={15} />
          </button>
          <span style={count > 0 ? { color: habit.color } : undefined}>{count}<small>/{habit.target}</small></span>
          <button type="button" onClick={() => onLog(habit, +1)} disabled={busy} aria-label={`Log one ${habit.name}`}>
            <TI icon={IconPlus} size={15} />
          </button>
        </div>
      ) : (
        <HabitCheckButton habit={habit} count={count} periodCount={periodCount} busy={busy} onLog={onLog} />
      )}
    </div>
  )
}

// A group (a habit with sub-habits): its progress and one check that marks them all.
function GroupRow({ habit, done, total, action, busy, onLog }: { habit: any; done: number; total: number; action: string; busy: boolean; onLog: () => void }) {
  return (
    <div className={`ovx-habit ovx-group${done >= total ? ' done' : ''}`}>
      <span className="ovx-habit-dot" style={{ background: habit.color }} />
      <div className="ovx-habit-main">
        <div className="ovx-habit-name">{habit.name}<span className="ovx-group-of">{done}/{total}</span></div>
      </div>
      <GroupCheck habit={habit} done={done} total={total} action={action} busy={busy} onLog={onLog} />
    </div>
  )
}

const AWAY_ICON: Record<string, Tabler> = { trip: IconPlane, off: IconBeach, other: IconLuggage }

// Today's trip or day off, and the next ones within a month, as a band across the top
// of the schedule. Tapping one opens the editor.
function AwayBand({ spans, today, onEdit }: { spans: AwaySpan[]; today: string; onEdit: () => void }) {
  const shown = upcomingAway(spans, today).slice(0, 2)
  if (!shown.length) return null
  return (
    <div className="ovx-away">
      {shown.map((s) => {
        const now = s.start <= today
        return (
          <button type="button" key={s.id} className={`ovx-away-band${now ? ' now' : ''}`} onClick={onEdit} title="Edit time away">
            <TI icon={AWAY_ICON[s.kind] || IconLuggage} size={16} />
            <span className="ovx-away-label">{now ? 'Away' : 'Next away'} · {s.label}</span>
            <span className="ovx-away-when">{awayStatus(s, today)}</span>
          </button>
        )
      })}
    </div>
  )
}

function Bar({ value, tone }: { value: number; tone?: string }) {
  return (
    <span className="ovx-bar" aria-hidden>
      <span style={{ width: `${Math.max(0, Math.min(100, value))}%`, ...(tone ? { background: tone } : {}) }} />
    </span>
  )
}

// Headroom colour: the bar is always "what's left", so short means trouble.
const headroomTone = (pct: number) => (pct <= 10 ? 'var(--red)' : pct <= 30 ? 'var(--amber)' : 'var(--ovx-bar)')

// ---------------------------------------------------------------------------

export default function OverviewView({ onNavigate, onAuthError }: OverviewViewProps) {
  const ownerName = useOwnerName()
  const [data, setData] = useState<any>({})
  const [errs, setErrs] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [doneIds, setDoneIds] = useState<Set<string>>(() => new Set())
  const [habitBusy, setHabitBusy] = useState<Set<string>>(() => new Set())
  const [habitNote, setHabitNote] = useState<{ habit: any; date: string } | null>(null)
  const [awayOpen, setAwayOpen] = useState(false)
  const { data: ai } = useAiUsageLive({ onAuthError })
  // A clock that ticks once a minute keeps "now" and "in 20m" honest.
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t) }, [])

  const load = useCallback(async () => {
    setRefreshing(true)
    const run = async (key: string, fn: () => Promise<any>): Promise<[string, any, string | null]> => {
      try { return [key, await fn(), null] }
      catch (e: any) {
        if (e instanceof AuthError) { onAuthError(); return [key, null, 'auth'] }
        return [key, null, networkText(e)]
      }
    }
    const results = await Promise.all([
      run('todos', getTodos),
      run('habits', () => getHabits(40)),
      run('cal', () => getCalendar(3)),
      run('inbox', getInboxCount),
      run('week', () => getGoals('this_week')),
      run('month', () => getGoals('this_month')),
      run('jobs', () => getJobs()),
      run('assistant', getAssistantUsage),
      run('prod', getProductivity),
      run('away', () => getAway()),
    ])
    // A section that loaded before keeps what it showed when a refresh fails (a
    // wake before the network is back); only one that never loaded says it failed.
    let failed = false
    setData((prev: any) => {
      const d: any = {}
      for (const [k, v, err] of results) d[k] = err && prev[k] != null ? prev[k] : v
      return d
    })
    setErrs((prevErrs) => {
      const e: Record<string, string> = {}
      for (const [k, , err] of results) if (err && (dataRef.current[k] == null || prevErrs[k])) e[k] = err
      return e
    })
    for (const [, , err] of results) if (err && err !== 'auth') failed = true
    lastLoad.current = Date.now()
    setDoneIds(new Set()); setLoaded(true); setRefreshing(false)
    return !failed
  }, [onAuthError])
  const dataRef = useRef<any>({})
  dataRef.current = data
  const lastLoad = useRef(0)
  useEffect(() => { load() }, [load])
  // Coming back to the page after a while (the tab showing, focus, the network
  // back): read it again, once for all of those, and again after 3 s and 10 s if
  // the network was not up yet.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let retries: ReturnType<typeof setTimeout>[] = []
    const wake = () => {
      if (document.visibilityState !== 'visible') return
      if (timer) clearTimeout(timer)
      timer = setTimeout(async () => {
        timer = null
        if (Date.now() - lastLoad.current < 30_000) return
        retries.forEach(clearTimeout)
        retries = []
        if (await load()) return
        retries = [3_000, 10_000].map((ms) => setTimeout(async () => { if (await load()) { retries.forEach(clearTimeout); retries = [] } }, ms))
      }, 300)
    }
    window.addEventListener('focus', wake)
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      if (timer) clearTimeout(timer)
      retries.forEach(clearTimeout)
      window.removeEventListener('focus', wake)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [load])
  // The morning check-in logs from outside this view.
  useEffect(() => {
    const on = () => { load() }
    window.addEventListener('totem:habits-changed', on)
    return () => window.removeEventListener('totem:habits-changed', on)
  }, [load])

  const ask = useCallback((text: string) => {
    const id = send({ text, kind: 'regular' })
    setActive(id)
    onNavigate('chat')
  }, [onNavigate])

  const completeTodo = useCallback(async (t: any) => {
    setDoneIds((s) => new Set(s).add(t.id))
    try {
      await closeTodo(t.id)
    } catch (e: any) {
      if (e instanceof AuthError) { onAuthError(); return }
      setDoneIds((s) => { const n = new Set(s); n.delete(t.id); return n })
      // A GitHub/Sheet-owned task can't be closed here; say so rather than flicker.
      pushError(e?.message || 'Could not complete that task')
    }
  }, [onAuthError])

  const habitWrite = useCallback(async (habitId: string, fields: any) => {
    if (habitBusy.has(habitId)) return
    setHabitBusy((s) => new Set(s).add(habitId))
    try {
      const payload = await logHabit({ id: habitId, ...fields })
      setData((d: any) => ({ ...d, habits: payload }))
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError()
      else pushError(e?.message || 'Could not log that habit')
    } finally {
      setHabitBusy((s) => { const n = new Set(s); n.delete(habitId); return n })
    }
  }, [habitBusy, onAuthError])

  const habitDay: string = data.habits?.today || ''
  // A group's check marks its hand-logged sub-habits done, or clears them once all are.
  const logGroup = useCallback(async (group: any) => {
    if (!habitDay || !data.habits || habitBusy.has(group.id)) return
    const t = groupToggle(data.habits.habits, group.id, data.habits.entries || {}, habitDay)
    if (!t.changes) { pushToast(`Nothing logged for ${group.name} today to clear.`, 'info', { duration: 3000 }); return }
    await habitWrite(group.id, { date: habitDay, complete: t.complete })
    pushToast(groupWords(group.name, t, 0, 0).result, 'info', {
      duration: 4000,
      action: { label: 'Undo', onClick: () => { void habitWrite(group.id, t.undo) } },
    })
  }, [habitDay, data.habits, habitBusy, habitWrite])
  const logDelta = useCallback((h: any, delta: number) => habitDay && habitWrite(h.id, { date: habitDay, delta }), [habitDay, habitWrite])
  const logValue = useCallback((h: any, value: number | null) => habitDay && habitWrite(h.id, { date: habitDay, value, complete: value !== null }), [habitDay, habitWrite])
  const saveHabitDay = useCallback(async ({ count, note, value, parts }: DaySave) => {
    if (!habitNote) return
    try {
      const payload = await logHabit({ id: habitNote.habit.id, date: habitNote.date, count, note, value, parts })
      setData((d: any) => ({ ...d, habits: payload }))
      setHabitNote(null)
    } catch (e) {
      if (e instanceof AuthError) { onAuthError(); return }
      throw e // the modal shows it inline
    }
  }, [habitNote, onAuthError])

  // ---- away ------------------------------------------------------------
  // The bridge's today is the owner's time zone; the device's is the fallback.
  const awayToday: string = data.away?.today || dayKey(now)
  const awaySpans: AwaySpan[] = data.away?.spans || []
  const awayNow = awaySpans.find((s) => s.start <= awayToday && awayToday <= s.end)

  // ---- calendar --------------------------------------------------------
  const today0 = startOfDay(now)
  const events: any[] = useMemo(
    () => [...(data.cal?.events || [])].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)),
    [data.cal],
  )
  const dayOf = (ev: any) => startOfDay(ev.allDay ? new Date(`${ev.start.slice(0, 10)}T00:00`) : ev.start).getTime()
  const todayEvents = events.filter((ev) => dayOf(ev) === today0.getTime())
  const tomorrow0 = new Date(today0); tomorrow0.setDate(tomorrow0.getDate() + 1)
  const tomorrowEvents = events.filter((ev) => dayOf(ev) === tomorrow0.getTime())
  const allDayToday = todayEvents.filter((ev) => ev.allDay)
  const timedToday = todayEvents.filter((ev) => !ev.allDay)
  const remaining = timedToday.filter((ev) => new Date(ev.end || ev.start) > now)
  // A long day drops what's already over; a short one keeps it, dimmed, so the
  // list still reads as the shape of the day.
  const timedShown = (timedToday.length > 5 ? remaining : timedToday).slice(0, 6)
  const showTomorrow = remaining.length < 3 && tomorrowEvents.length > 0

  // ---- todos -----------------------------------------------------------
  const todos: any[] = useMemo(() => (data.todos?.todos || []).filter((t: any) => !doneIds.has(t.id)), [data.todos, doneIds])
  const byUrgency = (a: any, b: any) => dueDiff(a.due) - dueDiff(b.due) || (b.priority || 1) - (a.priority || 1)
  const overdue = todos.filter((t) => t.due && dueDiff(t.due) < 0).sort(byUrgency)
  const dueToday = todos.filter((t) => t.due && dueDiff(t.due) === 0).sort(byUrgency)
  const focus = [...dueToday, ...overdue]
  // Nothing due: show what's next instead of a blank card.
  const upNext = focus.length ? [] : [...todos].sort((a, b) =>
    (a.due ? dueDiff(a.due) : 9999) - (b.due ? dueDiff(b.due) : 9999) || (b.priority || 1) - (a.priority || 1)).slice(0, 4)
  const taskShown = (focus.length ? focus : upNext).slice(0, 6)

  // ---- habits ----------------------------------------------------------
  const rawEntries = data.habits?.entries || {}
  const rawHabits: any[] = data.habits?.habits || []
  // Groups read as daily habits counting their sub-habits (web/src/habits/groups.ts).
  const folded = foldGroups(rawHabits, rawEntries, data.habits?.today)
  const entries = folded.entries
  const habits: any[] = folded.habits.filter((h: any) => !h.archived && !isSyncedSleep(h))
  const habitRows = habitTree(folded.habits).filter((r) => !isSyncedSleep(r.habit))
  // Done as the Habits page counts it: a daily habit at its target, a weekly or
  // monthly one logged today or with its quota met, a group with every sub-habit done.
  const habitsLeft = habitRows.filter((r) => !habitRowDone(rawHabits, r, rawEntries, habitDay))
  const habitsDoneToday = habitRows.length - habitsLeft.length
  // Habits the morning check-in still asks about (yesterday's, and this morning's), so a missed day can be filled in from here.
  // Before 4am yesterday's night is still tonight, as for the pop-up.
  const checkinLeft = data.habits && new Date().getHours() >= CHECKIN_FROM_HOUR ? checkinItems(data.habits).items.length : 0
  const pinned = habits.filter((h) => h.metric?.pinned)

  // ---- goals -----------------------------------------------------------
  const live = (g: any) => !g.abandoned
  const weekGoals: any[] = (data.week?.goals || []).filter(live)
  const monthGoals: any[] = (data.month?.goals || []).filter(live)
  const goalGroups = [
    { key: 'week', label: 'This week', goals: weekGoals },
    { key: 'month', label: data.month?.period?.label || 'This month', goals: monthGoals },
  ].filter((g) => g.goals.length)

  // ---- system ----------------------------------------------------------
  const jobs: any[] = data.jobs?.jobs || []
  const jobsOn = jobs.filter((j) => j.enabled)
  const failing = jobsOn.filter((j) => j.lastRun?.status === 'error')
  const nextJob = jobsOn.filter((j) => j.nextRunAt).sort((a, b) => a.nextRunAt - b.nextRunAt)[0]
  // Switched-off logins serve nothing, and a pooled seat running low is not news
  // while another in its pool can serve (the pills and nudges agree).
  const accounts: any[] = ai?.ok ? (ai.accounts || []).filter((a: any) => !a.hidden && !a.disabled) : []
  const pools: any[] = ai?.pools || []
  const tightest = (acct: any) => [...(acct.meters || [])].filter((m: any) => m.remainingPct != null && !isScopedMeter(m))
    .sort((a: any, b: any) => a.remainingPct - b.remainingPct)[0]
  // Another seat, not this one: the last seat serving is the one worth naming.
  const servesItself = (a: any) => a.state === 'ok' || a.state === 'low'
  const pooledAndServing = (a: any) => a.source === 'cliproxy' && pools.some((p) => p.backend === a.backend && p.total > 1 && p.usable - (servesItself(a) ? 1 : 0) > 0)
  const lowAccounts = accounts.filter((a) => { const m = tightest(a); return m && m.remainingPct <= 15 && !pooledAndServing(a) })
  const inboxOpen: number = data.inbox?.open || 0

  const daily = useMemo(() => {
    const a: any[] = data.assistant?.daily || []
    const p: any[] = data.prod?.daily || []
    const byDate = new Map<string, { ai: number; work: number }>()
    for (const r of a) byDate.set(r.date, { ai: r.count || 0, work: 0 })
    for (const r of p) byDate.set(r.date, { ai: byDate.get(r.date)?.ai || 0, work: r.count || 0 })
    return [...byDate.entries()].sort(([x], [y]) => (x < y ? -1 : 1)).slice(-14).map(([date, v]) => ({ date, ...v }))
  }, [data.assistant, data.prod])
  const dailyMax = Math.max(1, ...daily.map((d) => d.ai + d.work))

  // ---- header ----------------------------------------------------------
  const hour = now.getHours()
  const greeting = hour < 5 ? 'Still up' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const summary: string[] = []
  if (awayNow) summary.push(`away: ${awayNow.label}`)
  if (data.cal) summary.push(remaining.length ? `${remaining.length} ${remaining.length === 1 ? 'event' : 'events'} left` : 'No more events')
  if (data.todos) summary.push(focus.length ? `${focus.length} ${focus.length === 1 ? 'task' : 'tasks'} due` : 'nothing due')
  if (data.habits && habits.length) summary.push(habitsLeft.length ? `${habitsLeft.length} ${habitsLeft.length === 1 ? 'habit' : 'habits'} to go` : 'habits done')

  const attention: { key: string; icon: Tabler; text: React.ReactNode; tone: 'warn' | 'info'; to: NavTarget }[] = []
  if (inboxOpen) attention.push({
    key: 'inbox', icon: NAV_ICONS.inbox, tone: 'info', to: 'inbox',
    text: <><b>{inboxOpen} {inboxOpen === 1 ? 'proposal' : 'proposals'}</b> waiting in your inbox</>,
  })
  for (const j of failing.slice(0, 2)) attention.push({
    key: `job-${j.id}`, icon: IconAlertTriangle, tone: 'warn', to: JOBS_SECTION,
    text: <><b>{j.name}</b> failed {j.lastRun?.ts ? relAgo(j.lastRun.ts) : ''}{j.lastRun?.error ? <span className="ovx-attn-sub"> · {j.lastRun.error}</span> : null}</>,
  })
  for (const a of lowAccounts) {
    const m = tightest(a)
    attention.push({
      key: `ai-${a.id}`, icon: IconBolt, tone: 'warn', to: USAGE_SECTION,
      text: <><b>{a.displayName || a.label}</b> is down to {Math.round(m.remainingPct)}% of its {m.label.toLowerCase()}{m.resetsAt ? `, resets ${until(m.resetsAt)}` : ''}</>,
    })
  }

  return (
    <div className="ovx">
      <div className="ovx-inner">
        <header className="ovx-head">
          <div className="ovx-head-text">
            <h1>{ownerName ? `${greeting}, ${ownerName}` : greeting}</h1>
            <p>
              {now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
              {summary.length > 0 && (
                <span className="ovx-head-sum"><span className="ovx-sep"> · </span>{cap(summary.join(' · '))}</span>
              )}
            </p>
          </div>
          <button
            type="button"
            className={`ovx-icon-btn ovx-refresh${refreshing ? ' spin' : ''}`}
            onClick={load}
            aria-label="Refresh"
            title="Refresh"
          >
            <TI icon={IconRefresh} size={18} />
          </button>
        </header>

        <AskBox onAsk={ask} />

        {attention.length > 0 && (
          <div className="ovx-attn">
            {attention.map((a) => (
              <button type="button" key={a.key} className={`ovx-attn-row ${a.tone}`} onClick={() => onNavigate(a.to)}>
                <span className="ovx-attn-ico"><TI icon={a.icon} size={16} /></span>
                <span className="ovx-attn-text">{a.text}</span>
                <TI icon={IconChevronRight} size={16} className="ovx-attn-go" />
              </button>
            ))}
          </div>
        )}

        <nav className="ovx-apps" aria-label="Apps">
          {APPS.map((app) => (
            <button type="button" key={app.id} className="ovx-app" onClick={() => onNavigate(app.to)}>
              <span className="ovx-app-ico"><TI icon={app.icon} size={21} /></span>
              <span className="ovx-app-label">{app.label}</span>
            </button>
          ))}
        </nav>

        <div className="ovx-grid">
          <div className="ovx-col">
            <Section
              title="Schedule"
              meta={data.cal ? (todayEvents.length ? `${todayEvents.length} today` : '') : null}
              onOpen={() => onNavigate({ tab: 'productivity', app: 'calendar' })}
              about={() => data.cal && scheduleContext({ allDay: allDayToday, timed: timedToday, tomorrow: showTomorrow ? tomorrowEvents : [] }, now)}
            >
              {data.away && <AwayBand spans={awaySpans} today={awayToday} onEdit={() => setAwayOpen(true)} />}
              {errs.cal ? <Failed msg={errs.cal} />
                : !data.cal ? <Loading />
                : (
                  <div className="ovx-events">
                    {allDayToday.length > 0 && (
                      <div className="ovx-allday">
                        {allDayToday.map((ev) => <span key={ev.id} className="ovx-chip">{ev.title}</span>)}
                      </div>
                    )}
                    {timedShown.map((ev) => {
                      const start = new Date(ev.start), end = new Date(ev.end || ev.start)
                      const past = end <= now
                      const current = start <= now && end > now
                      return (
                        <button
                          type="button"
                          key={ev.id}
                          className={`ovx-event${past ? ' past' : ''}${current ? ' now' : ''}`}
                          onClick={() => onNavigate({ tab: 'productivity', app: 'calendar' })}
                        >
                          <span className="ovx-event-time">{clock(start)}</span>
                          <span className="ovx-event-rule" style={{ background: ACCOUNT_TONE[(ev.accountIndex ?? 0) % ACCOUNT_TONE.length] || undefined }} />
                          <span className="ovx-event-main">
                            <span className="ovx-event-title">{ev.title}</span>
                            <span className="ovx-event-sub">
                              {current ? <span className="ovx-now">Now · until {clock(end)}</span>
                                : !past && start > now ? <span>{until(start.getTime())} · until {clock(end)}</span>
                                : <span>Ended {clock(end)}</span>}
                              {ev.location && <span className="ovx-event-loc"><TI icon={IconMapPin} size={12} />{ev.location.split(',')[0]}</span>}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                    {!timedShown.length && !allDayToday.length && <Quiet>Nothing on the calendar today.</Quiet>}
                    {showTomorrow && (
                      <>
                        <div className="ovx-subhead">Tomorrow</div>
                        {tomorrowEvents.slice(0, 3).map((ev) => (
                          <button type="button" key={ev.id} className="ovx-event later" onClick={() => onNavigate({ tab: 'productivity', app: 'calendar' })}>
                            <span className="ovx-event-time">{ev.allDay ? 'All day' : clock(new Date(ev.start))}</span>
                            <span className="ovx-event-rule" style={{ background: ACCOUNT_TONE[(ev.accountIndex ?? 0) % ACCOUNT_TONE.length] || undefined }} />
                            <span className="ovx-event-main"><span className="ovx-event-title">{ev.title}</span></span>
                          </button>
                        ))}
                      </>
                    )}
                  </div>
                )}
              {data.away && !upcomingAway(awaySpans, awayToday).length && (
                <button type="button" className="ovx-away-add" onClick={() => setAwayOpen(true)}>
                  <TI icon={IconPlane} size={15} />Add time away
                </button>
              )}
            </Section>

            <Section
              title="Tasks"
              meta={data.todos ? (overdue.length ? <span className="ovx-overdue">{overdue.length} overdue</span> : `${todos.length} open`) : null}
              onOpen={() => onNavigate({ tab: 'productivity', app: 'todos' })}
              about={() => data.todos && tasksContext(taskShown, { open: todos.length, overdue: overdue.length })}
            >
              {errs.todos ? <Failed msg={errs.todos} />
                : !data.todos ? <Loading />
                : !todos.length ? <Quiet>No open tasks.</Quiet>
                : (
                  <div className="ovx-tasks">
                    {!focus.length && <div className="ovx-subhead first">Nothing due today. Up next</div>}
                    {taskShown.map((t) => {
                      const diff = t.due ? dueDiff(t.due) : null
                      return (
                        <div className="ovx-task" key={t.id}>
                          <button
                            type="button"
                            className={`ovx-check ${PRIORITY_CLASS[t.priority] || ''}`}
                            onClick={() => completeTodo(t)}
                            aria-label={`Complete ${t.content}`}
                            title="Mark complete"
                          >
                            <TI icon={IconCheck} size={13} stroke={2.5} />
                          </button>
                          <button type="button" className="ovx-task-open" onClick={() => onNavigate({ tab: 'productivity', app: 'todos' })}>
                            <span className="ovx-task-title">{t.content}</span>
                            {t.due && (
                              <span className={`ovx-due${diff! < 0 ? ' late' : diff === 0 ? ' today' : ''}`}>{dueLabel(t.due)}</span>
                            )}
                          </button>
                        </div>
                      )
                    })}
                    {focus.length > taskShown.length && (
                      <button type="button" className="ovx-more" onClick={() => onNavigate({ tab: 'productivity', app: 'todos' })}>
                        {focus.length - taskShown.length} more due
                      </button>
                    )}
                  </div>
                )}
            </Section>
            <Section title="Goals" meta={data.week?.period?.label} onOpen={() => onNavigate({ tab: 'productivity', app: 'goals' })} about={() => goalGroups.length ? goalsContext(goalGroups) : null}>
              {errs.week ? <Failed msg={errs.week} />
                : !data.week ? <Loading />
                : !goalGroups.length ? (
                  <div className="ovx-empty-action">
                    <Quiet>No goals set for this week or month.</Quiet>
                    <button type="button" className="ovx-pill-btn" onClick={() => onNavigate({ tab: 'productivity', app: 'goals' })}>
                      <TI icon={IconPlus} size={15} />Plan the week
                    </button>
                  </div>
                )
                : (
                  <div className="ovx-goals">
                    {goalGroups.map((group) => (
                      <div key={group.key} className="ovx-goal-group">
                        {goalGroups.length > 1 && <div className="ovx-subhead">{group.label}</div>}
                        {group.goals.slice(0, 4).map((g) => {
                          const pct = g.progress?.percent ?? (g.complete ? 100 : 0)
                          const steps = g.progress?.subGoalsTotal
                          return (
                            <button type="button" key={g.id} className={`ovx-goal${g.complete ? ' done' : ''}`} onClick={() => onNavigate({ tab: 'productivity', app: 'goals' })}>
                              <span className="ovx-goal-top">
                                <span className="ovx-goal-title">{g.title}</span>
                                <span className="ovx-goal-pct">{g.complete ? 'Done' : `${Math.round(pct)}%`}</span>
                              </span>
                              <Bar value={g.complete ? 100 : pct} tone={g.complete ? 'var(--green)' : undefined} />
                              {steps ? <span className="ovx-goal-sub">{g.progress.subGoalsDone} of {steps} steps</span> : null}
                            </button>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                )}
            </Section>
          </div>

          <div className="ovx-col">
            <Section
              title="Habits"
              meta={data.habits && habitRows.length ? `${habitsDoneToday} of ${habitRows.length} done` : null}
              onOpen={() => onNavigate({ tab: 'productivity', app: 'habits' })}
              about={() => habits.length ? habitsContext(habits, entries, habitDay, (h) => periodTotal(h, entries, habitDay)) : null}
            >
              {errs.habits ? <Failed msg={errs.habits} />
                : !data.habits ? <Loading />
                : !habits.length ? <Quiet>No habits yet. Add one in Habits, or ask Totem.</Quiet>
                : (
                  <div className="ovx-habits">
                    {habitRows.slice(0, 8).map(({ habit: h, children }) => {
                      const row = (x: any, nested = false) => (
                        <HabitRow
                          key={x.id}
                          habit={x}
                          nested={nested}
                          entry={entries[habitDay]?.[x.id]}
                          count={entries[habitDay]?.[x.id]?.count || 0}
                          periodCount={periodTotal(x, entries, habitDay)}
                          busy={habitBusy.has(x.id)}
                          onLog={logDelta}
                          onValue={logValue}
                          onNote={(habit) => setHabitNote({ habit: rawHabits.find((r) => r.id === habit.id) || habit, date: habitDay })}
                        />
                      )
                      if (!children.length) return row(h)
                      const { done, total } = groupProgress(rawHabits, h.id, rawEntries, habitDay)
                      return (
                        <React.Fragment key={h.id}>
                          <GroupRow habit={h} done={done} total={total} action={groupWords(h.name, groupToggle(rawHabits, h.id, rawEntries, habitDay), done, total).action} busy={habitBusy.has(h.id) || !children.some(handLogged)} onLog={() => { void logGroup(h) }} />
                          {children.map((c) => row(c, true))}
                        </React.Fragment>
                      )
                    })}
                    {habitRows.length > 8 && (
                      <button type="button" className="ovx-more" onClick={() => onNavigate({ tab: 'productivity', app: 'habits' })}>
                        {habitRows.length - 8} more
                      </button>
                    )}
                    {checkinLeft > 0 && (
                      <button type="button" className="ovx-more ovx-checkin" onClick={() => window.dispatchEvent(new Event(OPEN_HABIT_CHECKIN))}>
                        Check in · {checkinLeft} to answer<TI icon={IconChevronRight} size={14} />
                      </button>
                    )}
                  </div>
                )}
            </Section>

          </div>
        </div>

        {pinned.length > 0 && (
          <div className="ovx-pinned">
            {pinned.map((h) => (
              <Section key={h.id} className="ovx-metric" title={h.metric.label} meta={h.name !== h.metric.label ? `from ${h.name}` : null} onOpen={() => onNavigate({ tab: 'productivity', app: 'habits' })} about={() => habitMetricContext(h, entries, habitDay)}>
                <HabitMetricSection habit={h} entries={entries} today={habitDay} compact days={30} />
              </Section>
            ))}
          </div>
        )}

        <section className="ovx-system" aria-label="Totem">
          <ChatAbout of={() => systemContext({
            quotas: accounts.map((a) => ({ name: a.displayName || a.label, label: tightest(a)?.label, remainingPct: tightest(a)?.remainingPct })),
            jobsOn: jobsOn.length, jobsTotal: jobs.length,
            failing: failing.map((j) => ({ name: j.name, error: j.lastRun?.error })),
            nextJob, requestsToday: data.assistant?.today,
          })} />
          <button type="button" className="ovx-sys" onClick={() => onNavigate(USAGE_SECTION)}>
            <span className="ovx-sys-head">AI limits<TI icon={IconChevronRight} size={15} /></span>
            {!ai ? <Loading />
              : !ai.ok ? <span className="ovx-quiet">{(ai as any).error || 'Quota unavailable'}</span>
              : (
                <span className="ovx-quota">
                  {accounts.map((acct) => {
                    const m = tightest(acct)
                    return (
                      <span className="ovx-quota-row" key={acct.id}>
                        <ProviderLogo driver={acct.backend} name={acct.displayName || acct.label} size={15} />
                        <span className="ovx-quota-name">{acct.displayName || acct.label}</span>
                        {m ? (
                          <>
                            <Bar value={m.remainingPct} tone={headroomTone(m.remainingPct)} />
                            <span className="ovx-quota-pct">{Math.round(m.remainingPct)}%</span>
                          </>
                        ) : <span className="ovx-quota-pct muted">{acct.status === 'ok' ? '—' : 'error'}</span>}
                      </span>
                    )
                  })}
                </span>
              )}
          </button>

          <button type="button" className="ovx-sys" onClick={() => onNavigate(JOBS_SECTION)}>
            <span className="ovx-sys-head">Jobs<TI icon={IconChevronRight} size={15} /></span>
            {errs.jobs ? <span className="ovx-quiet">{errs.jobs}</span>
              : !data.jobs ? <Loading />
              : (
                <>
                  <span className="ovx-sys-value">
                    <span className={`ovx-dot ${failing.length ? 'bad' : 'good'}`} />
                    {failing.length ? `${failing.length} failing` : 'All healthy'}
                  </span>
                  <span className="ovx-sys-sub">{jobsOn.length} of {jobs.length} on</span>
                  {nextJob && <span className="ovx-sys-sub">Next: {nextJob.name} {until(nextJob.nextRunAt)}</span>}
                </>
              )}
          </button>

          <button type="button" className="ovx-sys" onClick={() => onNavigate(USAGE_SECTION)}>
            <span className="ovx-sys-head">Activity<TI icon={IconChevronRight} size={15} /></span>
            {!data.assistant && !data.prod ? (loaded ? <span className="ovx-quiet">Unavailable</span> : <Loading />)
              : (
                <>
                  <span className="ovx-sys-value">
                    {data.assistant?.today ?? 0} <small>requests today</small>
                  </span>
                  <span className="ovx-spark" role="img" aria-label="Requests and actions over the last 14 days">
                    {daily.map((d) => (
                      <span key={d.date} className="ovx-spark-col" title={`${d.date}: ${d.ai} AI requests, ${d.work} actions`}>
                        <span className="w" style={{ height: `${(d.work / dailyMax) * 100}%` }} />
                        <span className="a" style={{ height: `${(d.ai / dailyMax) * 100}%` }} />
                      </span>
                    ))}
                  </span>
                  <span className="ovx-sys-sub">
                    <span className="ovx-key a" />AI <span className="ovx-key w" />Actions · last 14 days
                  </span>
                </>
              )}
          </button>
        </section>
      </div>

      {awayOpen && (
        <AwayEditor
          spans={awaySpans.filter((s) => s.end >= awayToday)}
          today={awayToday}
          onClose={() => setAwayOpen(false)}
          onChange={(spans) => setData((d: any) => ({ ...d, away: { ...(d.away || {}), today: awayToday, spans } }))}
          onAuthError={onAuthError}
        />
      )}
      {habitNote && (
        <DayModal
          habit={habitNote.habit}
          date={habitNote.date}
          entry={entries[habitNote.date]?.[habitNote.habit.id]}
          onClose={() => setHabitNote(null)}
          onSave={saveHabitDay}
        />
      )}
    </div>
  )
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function relAgo(ts: number): string {
  const m = Math.round((Date.now() - ts) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}
