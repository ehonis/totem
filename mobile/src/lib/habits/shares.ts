// Shared habits (habits/shares.ts on the bridge): who the owner shares each habit
// with, and how they are doing. One copy for the web and the app: this file is
// mirrored byte for byte at mobile/src/lib/habits/shares.ts and imports nothing.

export interface SharePerson {
  id: string
  name: string
  /** The friend's link, absolute when the bridge knows its public URL. */
  url: string
  path: string
  habitIds: string[]
  createdAt: string
  lastSeenAt: string | null
  /** Devices that get a push when the owner finishes. */
  devices: number
  /** Their marks: date → habit id → count. */
  entries: Record<string, Record<string, number>>
  /** Their notes: date → habit id → text. Missing from a bridge older than notes. */
  notes?: Record<string, Record<string, string>>
}

export interface SharesPayload {
  today: string
  people: SharePerson[]
}

export interface ShareHabit {
  id: string
  cadence: 'daily' | 'weekly' | 'monthly'
  target: number
}

/** The people one habit is shared with, in the order they were added. */
export function sharedWith(shares: SharesPayload | null | undefined, habitId: string): SharePerson[] {
  return (shares?.people || []).filter((p) => p.habitIds.includes(habitId))
}

/** The link to hand over: the bridge's absolute one, else this page's origin plus the path. */
export function shareLink(person: SharePerson, origin: string): string {
  return /^https?:\/\//.test(person.url) ? person.url : `${origin.replace(/\/+$/, '')}${person.path}`
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** Whether the friend finished the habit on `date` (a weekly or monthly one: marked it). */
export function friendDone(person: SharePerson, habit: ShareHabit, date: string): boolean {
  const n = person.entries[date]?.[habit.id] || 0
  return habit.cadence === 'daily' ? n >= habit.target : n > 0
}

/** Days in a row the friend has finished a daily habit, ending `today` or the day before. */
export function friendStreak(person: SharePerson, habit: ShareHabit, today: string): number {
  if (habit.cadence !== 'daily') return 0
  let d = friendDone(person, habit, today) ? today : addDays(today, -1)
  let n = 0
  while (friendDone(person, habit, d) && n < 400) { n++; d = addDays(d, -1) }
  return n
}

/** The friend's note on the habit for `date`, or '' when they left none. */
export function friendNote(person: SharePerson, habitId: string, date: string): string {
  return person.notes?.[date]?.[habitId] || ''
}

/** What a habit's row says about each friend on `date`. */
export function friendMarks(shares: SharesPayload | null | undefined, habit: ShareHabit, date: string, today: string) {
  return sharedWith(shares, habit.id).map((p) => ({
    id: p.id,
    name: p.name,
    done: friendDone(p, habit, date),
    streak: friendStreak(p, habit, today),
    note: friendNote(p, habit.id, date),
  }))
}

/** One day of a friend's history on a habit, for the owner's grid. */
export interface FriendDay {
  date: string
  /** 0 nothing, 1–3 part of a daily target, 4 done. Past today it is 0 and `future`. */
  level: number
  count: number
  note: string
  future: boolean
}

/** A friend's history on one habit: what the owner's expanded habit shows for them. */
export interface FriendProgress {
  id: string
  name: string
  lastSeenAt: string | null
  /** Days in a row, as friendStreak (daily habits only, else 0). */
  streak: number
  /** The longest run in `days` (daily habits only, else 0). */
  best: number
  /** Days marked done in the last 30. */
  recent: number
  /** Whole Monday–Sunday weeks (as Totem's grids), oldest first, the last holding today. */
  days: FriendDay[]
  /** Their notes in `days`, newest first. */
  notes: { date: string; note: string }[]
}

/** Days since Monday: 0 on a Monday, 6 on a Sunday. */
function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7
}

/**
 * Each friend's history on `habit` over the last `weeks` weeks. The bridge sends the
 * owner 70 days of their marks (SHARE_DAYS), so 10 weeks always fit inside it.
 */
export function friendProgress(shares: SharesPayload | null | undefined, habit: ShareHabit, today: string, weeks = 10): FriendProgress[] {
  const start = addDays(today, -weekdayOf(today) - 7 * (weeks - 1))
  return sharedWith(shares, habit.id).map((p) => {
    const days: FriendDay[] = []
    let run = 0
    let best = 0
    let recent = 0
    for (let i = 0; i < weeks * 7; i++) {
      const date = addDays(start, i)
      const future = date > today
      const count = future ? 0 : p.entries[date]?.[habit.id] || 0
      const done = !future && friendDone(p, habit, date)
      const level = done ? 4 : count > 0 ? Math.min(3, Math.max(1, Math.floor((count / Math.max(1, habit.target)) * 4))) : 0
      days.push({ date, level, count, note: future ? '' : friendNote(p, habit.id, date), future })
      if (future) continue
      run = done ? run + 1 : 0
      if (run > best) best = run
      if (done && date > addDays(today, -30)) recent++
    }
    const notes = days.filter((d) => d.note).map((d) => ({ date: d.date, note: d.note })).reverse()
    const daily = habit.cadence === 'daily'
    return {
      id: p.id,
      name: p.name,
      lastSeenAt: p.lastSeenAt,
      streak: friendStreak(p, habit, today),
      best: daily ? best : 0,
      recent,
      days,
      notes,
    }
  })
}
