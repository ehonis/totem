// Where Wrapped's parts come from (docs/feed.md → Wrapped). Each builder is pure over
// what the bridge already reads, so the bridge only hands over its readers:
//
// - Dev: merged pull requests (the Dev tab's search), T3 Code threads worked in (the
//   `t3code` connection, as a task's Link thread lists them; a floor when its list is
//   capped or a machine is unreachable), orchestrated runs.
// - How you prompt: the owner's own messages in Totem's chats (not wakes, approvals,
//   compactions, voice or totems' chats); T3 Code threads as a count beside them.
// - Habits and tasks: habits logged by hand (never an app's or WHOOP's fill,
//   and never Krakatoa), tasks done.
// - Fitness: Strava activities and WHOOP nights, both read through Bushido.
// - AI usage: Totem's own usage log.
//
// A reader that throws is unreadable (null), never zeros: its numbers are left out,
// and a part with no readable source is no part.
import { dayOf } from './week.ts'
import type { Range } from './week.ts'
import type { AiStats, DevStats, FitnessStats, LifeStats, PromptingStats } from './parts.ts'

const inRange = (ms: number, r: Range) => Number.isFinite(ms) && ms >= r.startMs && ms < r.endMs
const inDays = (key: unknown, r: Range) => typeof key === 'string' && key >= r.from && key <= r.to
const ms = (v: unknown) => (typeof v === 'number' ? v : Date.parse(String(v ?? '')))
const round1 = (n: number) => Math.round(n * 10) / 10
const tally = (values: string[]) => {
  const m = new Map<string, number>()
  for (const v of values) if (v) m.set(v, (m.get(v) || 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}
const median = (xs: number[]) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const weekdayName = (key: string) => WEEKDAYS[new Date(`${key}T12:00:00Z`).getUTCDay()]
const hourOf = (t: number, tz: string) => {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date(t)))
  return Number.isFinite(h) ? h % 24 : null
}

/* ------------------------------------------------------------------ dev */

/** T3 Code's thread list as the bridge reads it: capped, and maybe missing a machine. */
export interface T3List {
  threads: any[]
  /** The list hit its cap (a machine's or the merged one's), so older threads were left out. */
  capped?: boolean
  /** The newest time before which a thread may have been cut; without it, the list's oldest. */
  cutoff?: string | null
  /** A machine could not be reached, so its threads are missing. */
  partial?: boolean
}

/**
 * Threads worked in (updated) inside the range. `atLeast` when the count is a floor:
 * a machine was unreachable, or a cap cut the list at a time still inside the range.
 */
export function t3Count(list: T3List | any[] | null, range: Range): { count: number; atLeast: boolean } | null {
  if (list == null) return null
  const l: T3List = Array.isArray(list) ? { threads: list } : list
  const all = l.threads || []
  const count = all.filter((t) => inRange(ms(t?.updatedAt), range)).length
  const cut = l.cutoff ? ms(l.cutoff) : Math.min(...all.map((t) => ms(t?.updatedAt)).filter(Number.isFinite))
  return { count, atLeast: Boolean(l.partial) || (Boolean(l.capped) && !(cut < range.startMs)) }
}

export function devStats({ pulls, threads, runs }: { pulls: any[] | null; threads: T3List | any[] | null; runs: any[] | null }, range: Range, tz: string): DevStats | null {
  const t3 = t3Count(threads, range)
  // Neither GitHub nor T3 Code could be read: no part, never a part of zeros.
  if (pulls == null && t3 == null) return null
  const merged = (pulls || []).filter((p) => inRange(ms(p?.mergedAt), range))
  const days = tally(merged.map((p) => dayOf(ms(p.mergedAt), tz)))
  return {
    mergedPrs: pulls == null ? null : merged.length,
    repos: tally(merged.map((p) => String(p.repo || '').split('/').pop())).slice(0, 4).map(([name, count]) => ({ name, count })),
    titles: merged.slice(-3).reverse().map((p) => String(p.title || '')).filter(Boolean),
    threads: t3 ? t3.count : null,
    threadsAtLeast: Boolean(t3?.atLeast),
    runs: runs == null ? null : runs.filter((r) => inRange(ms(r?.updatedAt || r?.receivedAt), range)).length,
    busiestDay: days.length && merged.length >= 2 ? weekdayName(days[0][0]) : null,
  }
}

/* ------------------------------------------------------------- prompting */

/** The owner's own words to an agent, from full chats. Never a wake, an approval's reply, a compaction or speech. */
export function ownerMessages(chats: any[], range: Range) {
  const out: { text: string; at: number; files: number; chat: string }[] = []
  for (const chat of chats || []) {
    if (!chat || chat.kind === 'voice' || String(chat.id || '').startsWith('totem-')) continue
    for (const m of chat.messages || []) {
      if (m?.role !== 'user' || m.command || m.wake || m.inbox || m.voice || m.handoff) continue
      const at = Number(m.createdAt)
      if (!inRange(at, range)) continue
      out.push({ text: typeof m.content === 'string' ? m.content : '', at, files: Array.isArray(m.attachments) ? m.attachments.length : 0, chat: chat.id })
    }
  }
  return out
}

const OPENER_STOP = new Set(['i', 'the', 'a', 'an', 'and', 'to', 'of', 'in', 'on', 'for', 'it', 'is'])
export function promptingStats(messages: ReturnType<typeof ownerMessages>, t3Threads: number | null, tz: string, t3AtLeast = false): PromptingStats {
  const openers = tally(messages.map((m) => {
    const words = m.text.toLowerCase().replace(/[^a-z' ]+/g, ' ').trim().split(/\s+/).slice(0, 2)
    return words.length === 2 && !OPENER_STOP.has(words[0]) ? words.join(' ') : ''
  })).filter(([, n]) => n >= 2).slice(0, 3).map(([w]) => w)
  const hours = tally(messages.map((m) => String(hourOf(m.at, tz) ?? '')))
  return {
    messages: messages.length,
    chats: new Set(messages.map((m) => m.chat)).size,
    medianChars: median(messages.map((m) => m.text.trim().length)),
    questionShare: messages.length ? round1(messages.filter((m) => /\?\s*$/.test(m.text.trim()) || /^(how|what|why|when|where|which|who|can|could|should|is|are|does|do|will)\b/i.test(m.text.trim())).length / messages.length * 100) / 100 : 0,
    withFiles: messages.filter((m) => m.files > 0).length,
    openers,
    busiestHour: hours.length && hours[0][0] !== '' ? Number(hours[0][0]) : null,
    t3Threads,
    t3AtLeast: t3Threads != null && t3AtLeast,
  }
}

/* ------------------------------------------------------------------ life */

/**
 * A habit someone else fills: an app (`linkedApp`: Bushido posts its own, and Krakatoa is
 * never a part), WHOOP's sleep, or one the bridge marks as filled elsewhere (as
 * `habitFilledElsewhere` in bridge.ts decides). None of them is a check-in by hand.
 */
const filledElsewhere = (h: any) => Boolean(h?.linkedApp) || h?.metric?.source === 'whoop-sleep' || h?.filledElsewhere === true

export function lifeStats({ habits, entries, tasks }: { habits: any[] | null; entries: Record<string, Record<string, any>> | null; tasks: any[] | null }, range: Range): LifeStats | null {
  // Neither the habits file nor the task list could be read: no part.
  if (habits == null && tasks == null) return null
  const own = new Map((habits || []).filter((h) => h && !h.archived && !filledElsewhere(h)).map((h) => [h.id, h]))
  const days = new Set<string>()
  const perHabit = new Map<string, Set<string>>()
  let habitEntries = 0
  for (const [date, day] of Object.entries(entries || {})) {
    if (!inDays(date, range)) continue
    for (const [id, e] of Object.entries(day || {})) {
      // An app's or WHOOP's fill is not a check-in.
      if (!own.has(id) || !(Number(e?.count) > 0) || e?.skipped || e?.source) continue
      days.add(date)
      habitEntries += 1
      if (!perHabit.has(id)) perHabit.set(id, new Set())
      perHabit.get(id).add(date)
    }
  }
  const best = [...perHabit.entries()].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))[0]
  return {
    habitDays: habits == null ? null : days.size,
    habitEntries: habits == null ? null : habitEntries,
    bestHabit: best ? { name: String(own.get(best[0])?.name || best[0]), days: best[1].size } : null,
    tasksDone: tasks == null ? null : tasks.filter((t) => t?.outcome !== 'not_doing' && inRange(ms(t?.completedAt), range)).length,
  }
}

/* ---------------------------------------------------------------- fitness */

export function fitnessStats({ activities, nights }: { activities: any[] | null; nights: any[] | null }, range: Range): FitnessStats | null {
  if (activities == null && nights == null) return null
  const acts = (activities || []).filter((a) => inDays(a?.date, range))
  const longest = [...acts].sort((a, b) => (Number(b.distanceKm) || 0) - (Number(a.distanceKm) || 0))[0]
  const byDate = new Map<string, number>()
  for (const n of nights || []) {
    if (!inDays(n?.date, range)) continue
    byDate.set(n.date, Math.max(byDate.get(n.date) || 0, Number(n.totalMin) || 0))
  }
  const mins = [...byDate.values()].filter((m) => m > 0)
  return {
    activities: activities == null ? null : acts.length,
    distanceKm: round1(acts.reduce((s, a) => s + (Number(a.distanceKm) || 0), 0)),
    movingMinutes: Math.round(acts.reduce((s, a) => s + (Number(a.movingMin) || 0), 0)),
    longest: longest && Number(longest.distanceKm) > 0 ? { name: String(longest.name || 'Activity'), km: round1(Number(longest.distanceKm)) } : null,
    sleepNights: nights == null ? null : mins.length,
    avgSleepHours: mins.length ? round1(mins.reduce((s, m) => s + m, 0) / mins.length / 60) : null,
  }
}

/* -------------------------------------------------------------------- ai */

/** The usage log's lines for the range, read from the end (the file only grows). */
export function aiStats(logText: string, range: Range, tz: string): AiStats {
  const events: any[] = []
  const lines = String(logText || '').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue
    let ev
    try { ev = JSON.parse(lines[i]) } catch { continue }
    const t = Number(ev?.ts)
    if (t < range.startMs) break
    if (!inRange(t, range) || ev.agentless || !ev.provider) continue
    events.push(ev)
  }
  return {
    runs: events.length,
    days: new Set(events.map((e) => dayOf(e.ts, tz))).size,
    byProvider: tally(events.map((e) => String(e.provider))).slice(0, 4).map(([name, runs]) => ({ name, runs })),
    byChannel: tally(events.map((e) => String(e.channel || 'other'))).slice(0, 4).map(([name, runs]) => ({ name, runs })),
  }
}

/* ------------------------------------------------------------- the readers */

export interface WrappedReaders {
  pulls?: (range: Range) => Promise<any[]>
  /** T3 Code's threads; throws when no machine could be reached. */
  t3Threads?: () => Promise<T3List | any[]>
  devRuns?: () => Promise<any[]>
  chats?: (range: Range) => Promise<any[]>
  habits?: () => Promise<{ habits: any[]; entries: Record<string, any> }>
  doneTasks?: () => Promise<any[]> | any[]
  activities?: (range: Range) => Promise<any[]>
  nights?: (range: Range) => Promise<any[]>
  usageLog?: () => Promise<string>
}

/**
 * How long one reader may take: under the wrap's 20 s for a whole part
 * (`SOURCE_TIMEOUT_MS` in wrapped.ts), so a reader that hangs is unread on its own and
 * the part keeps what its other readers read.
 */
export const READER_TIMEOUT_MS = 18_000

const orNull = async <T>(fn: (() => Promise<T> | T) | undefined, ms: number): Promise<T | null> => {
  if (!fn) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms) })
  try {
    return (await Promise.race([Promise.resolve().then(fn), late])) ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * WrappedSources over the bridge's readers. A part is unreadable (null) only when every
 * reader that could qualify it failed; one that failed beside another that read is left
 * out of the numbers (null), never counted as zero.
 */
export function wrappedSources(r: WrappedReaders, tz: string, { readerTimeoutMs = READER_TIMEOUT_MS } = {}) {
  const read = <T>(fn: (() => Promise<T> | T) | undefined) => orNull(fn, readerTimeoutMs)
  return {
    dev: async (range: Range) => {
      const [pulls, threads, runs] = await Promise.all([read(() => r.pulls?.(range)), read(r.t3Threads), read(r.devRuns)])
      return devStats({ pulls, threads, runs }, range, tz)
    },
    prompting: async (range: Range) => {
      if (!r.chats) return null
      const [chats, threads] = await Promise.all([r.chats(range), read(r.t3Threads)])
      const t3 = t3Count(threads, range)
      return promptingStats(ownerMessages(chats, range), t3 ? t3.count : null, tz, Boolean(t3?.atLeast))
    },
    life: async (range: Range) => {
      const [state, tasks] = await Promise.all([read(r.habits), read(r.doneTasks)])
      return lifeStats({ habits: state?.habits ?? null, entries: state?.entries ?? null, tasks }, range)
    },
    fitness: async (range: Range) => {
      const [activities, nights] = await Promise.all([read(() => r.activities?.(range)), read(() => r.nights?.(range))])
      return fitnessStats({ activities, nights }, range)
    },
    ai: async (range: Range) => (r.usageLog ? aiStats(await r.usageLog(), range, tz) : null),
  }
}
