// The task list's date words and day arithmetic, one copy for the web and the iPhone
// app: web/src/todos/format.ts is mirrored byte for byte to mobile/src/lib/todos/
// (mobile/src/features/todos/shared.test.mjs checks it). Pure: no React, React Native
// or DOM, so vitest and node's test runner both load it as is.
//
// A due date is a plain local calendar day ("YYYY-MM-DD"), so day arithmetic steps
// day keys (addDays) and never adds 24 hours to an instant: on the night the clocks
// spring forward, "now + 24 h" lands two calendar days later.
import type { DueWhen, TodoStatus } from './types'

export const STATUS_LABEL: Record<TodoStatus, string> = { todo: 'To Do', done: 'Done' }
export const SOURCE_LABEL = { local: 'Private', github: 'GitHub', sheet: 'Sheet' } as const

const pad = (value: number) => String(value).padStart(2, '0')
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/

/** The local calendar day of an instant, as "YYYY-MM-DD". */
export function dateKey(value: Date) {
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
}

/** Whether a value is a "YYYY-MM-DD" day key naming a real day (not "2026-02-30"). */
export function isDayKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const at = parseDateKey(value)
  return at !== null && dateKey(at) === value
}

/** Parse a "YYYY-MM-DD" day key as local midnight. */
export function parseDateKey(value: string): Date | null {
  const match = DAY_KEY.exec(value)
  if (!match) return null
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

/**
 * The day key `days` calendar days after `key` (negative goes back). Counted at local
 * noon, so a zone whose clocks change at midnight cannot push it into the wrong day.
 */
export function addDays(key: string, days: number) {
  const match = DAY_KEY.exec(key)
  if (!match) throw new RangeError(`Not a day key: ${key}`)
  return dateKey(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days, 12))
}

/** A local "YYYY-MM-DDTHH:mm" (the web's datetime-local value) for a Date. */
export function localDateTimeKey(value: Date) {
  return `${dateKey(value)}T${pad(value.getHours())}:${pad(value.getMinutes())}`
}

/** "Nov 12" for a day key. */
export function dateLabel(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(year, month - 1, day))
}

// The snooze presets are Settings → Tasks › Snooze options, resolved by snooze/presets.ts
// (resolveSnoozePresets), which steps calendar days the same way.

// The quick reschedule set. A due date is a plain local calendar day, so these are day
// keys rather than instants: there is no time of day to preserve.
export function dueDateChoices(now: Date) {
  const today = dateKey(now)
  return [
    { label: 'Today', key: today },
    { label: 'Tomorrow', key: addDays(today, 1) },
    { label: 'Next week', key: addDays(today, (8 - now.getDay()) % 7 || 7) },
  ].map((option) => ({ ...option, detail: dateLabel(option.key) }))
}

/*
 * A part of the due day: morning, midday (lunch) or night. Not a clock time, on
 * purpose: it orders a day's tasks and reads beside the day ("Today · Morning"),
 * and nothing turns late at a set hour. It belongs to a due date; the bridge clears
 * it with the date (todos/service.ts).
 */
export const DUE_WHEN_ORDER: readonly DueWhen[] = ['morning', 'midday', 'night']
export const DUE_WHEN_LABEL: Record<DueWhen, string> = { morning: 'Morning', midday: 'Midday', night: 'Night' }
export const DUE_WHEN_DETAIL: Record<DueWhen, string> = { morning: 'Start of the day', midday: 'Around lunch', night: 'Evening' }

export function isDueWhen(value: unknown): value is DueWhen {
  return value === 'morning' || value === 'midday' || value === 'night'
}

export function dueWhenRank(value: unknown): number {
  return isDueWhen(value) ? DUE_WHEN_ORDER.indexOf(value) : DUE_WHEN_ORDER.length
}

/**
 * The due date and part of the day a change asks for, given what the task has now:
 * a new date keeps the part of the day and no date clears it. A part of the day
 * picked on its own is today's when the task has no date (the bridge refuses one
 * with no date) or, while it is open, a past one (an overdue row shows only its day,
 * so the pick would otherwise change nothing in sight).
 */
export function dueChange(current: { dueDate: string | null; dueWhen?: DueWhen | null; status?: TodoStatus }, change: { dueDate?: string | null; dueWhen?: DueWhen | null }, now: Date): { dueDate: string | null; dueWhen: DueWhen | null } {
  const today = dateKey(now)
  const when = change.dueWhen !== undefined ? change.dueWhen : (current.dueWhen ?? null)
  let date = change.dueDate !== undefined ? change.dueDate : current.dueDate
  if (change.dueDate === undefined && change.dueWhen && (!date || (date < today && current.status !== 'done'))) date = today
  if (!date) return { dueDate: null, dueWhen: null }
  return { dueDate: date, dueWhen: isDueWhen(when) ? when : null }
}

export type DueTone = '' | 'overdue' | 'today' | 'upcoming'

// A finished task has no due state left to report. Leaving the date red said the
// task was late at a moment when lateness had stopped being a fact about it.
export function dueTone(value: string | null, now: Date, status: TodoStatus): DueTone {
  if (!value || status === 'done') return ''
  const key = dateKey(now)
  return value < key ? 'overdue' : value === key ? 'today' : 'upcoming'
}

/**
 * A row's due words: "Overdue · Oct 30", "Today", "Tomorrow", "Nov 12", with the part
 * of the day after it ("Today · Morning", "Nov 12 · Night"). A finished task gets the
 * plain date; an overdue one only its day, since its part of the day is past too.
 */
export function dueText(dueDate: string, now: Date, status: TodoStatus = 'todo', when?: DueWhen | null) {
  const tone = dueTone(dueDate, now, status)
  if (tone === 'overdue') return `Overdue · ${dateLabel(dueDate)}`
  const day = tone === 'today' ? 'Today' : tone === 'upcoming' && dueDate === addDays(dateKey(now), 1) ? 'Tomorrow' : dateLabel(dueDate)
  return isDueWhen(when) ? `${day} · ${DUE_WHEN_LABEL[when]}` : day
}

export interface DueMark { text: string; tone: DueTone; when: DueWhen | null }

/**
 * A row's due mark under the group it is drawn in (`section`, a list section key or
 * any other place): under Today only its part of the day ("Morning", or nothing),
 * under Overdue only its day, elsewhere dueText. Null when there is nothing to say.
 */
export function dueMark(dueDate: string | null, dueWhen: DueWhen | null | undefined, section: string, now: Date, status: TodoStatus = 'todo'): DueMark | null {
  if (!dueDate) return null
  const tone = dueTone(dueDate, now, status)
  const when = isDueWhen(dueWhen) && tone !== 'overdue' ? dueWhen : null
  if (section === 'today' && tone === 'today') return when ? { text: DUE_WHEN_LABEL[when], tone, when } : null
  if (section === 'overdue' && tone === 'overdue') return { text: dateLabel(dueDate), tone, when: null }
  return { text: dueText(dueDate, now, status, when), tone, when }
}

/** "18:00" as the clock reads it where you are. */
export function archiveHourLabel(value: string) {
  const [hours, minutes] = value.split(':').map(Number)
  const at = new Date()
  at.setHours(hours, minutes, 0, 0)
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(at)
}
