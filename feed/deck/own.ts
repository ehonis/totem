// Lines about his own week (docs/feed.md → The deck), counted in code from readers the
// bridge already hands to Weekly Wrapped. Only the finished line is stored: never his
// words, a title or a name. Never money, and nothing about his health past sleep and
// rides. A reader that cannot be read makes no line, never a line that says zero.
import { valueLabel } from '../../web/src/feed/deck.ts'
import { rangeOf } from '../wrapped/week.ts'
import type { Range } from '../wrapped/week.ts'
import { devStats, fitnessStats, lifeStats, ownerMessages } from '../wrapped/sources.ts'
import type { WrappedReaders } from '../wrapped/sources.ts'
import { addDays } from '../../dates/day-keys.ts'
import type { Entry } from './make.ts'

/** The readers a line may use: none for money or anything else. */
export type OwnReaders = Pick<WrappedReaders, 'pulls' | 'chats' | 'habits' | 'doneTasks' | 'activities' | 'nights'>
export interface OwnLine { kind: string; text: string; page: string; pageLabel: string; topics: string[] }

const WORDS_A_PAGE = 275
const MARATHON_KM = 42.195
const n = (v: number) => valueLabel(Math.round(v))
const times = (x: number) => (x < 1.95 ? '' : `${valueLabel(Math.round(x * 10) / 10)} `)

export function wordLine(words: number): OwnLine | null {
  const pages = Math.round(words / WORDS_A_PAGE)
  if (pages < 8) return null
  return { kind: 'words', text: `You sent your agents ${n(words)} words in the last seven days. That is about ${n(pages)} pages of a paperback.`, page: '/chat', pageLabel: 'Chats', topics: ['your week'] }
}
export function taskLine(done: number | null | undefined): OwnLine | null {
  if (!done || done < 5) return null
  return { kind: 'tasks', text: `You finished ${n(done)} tasks in the last seven days${done >= 14 ? `, ${valueLabel(Math.round((done / 7) * 10) / 10)} a day` : ''}.`, page: '/productivity/todos', pageLabel: 'Tasks', topics: ['your week'] }
}
export function habitLine(days: number | null | undefined): OwnLine | null {
  if (!days || days < 5) return null
  return { kind: 'habits', text: days >= 7 ? 'You logged a habit on every one of the last seven days.' : `You logged a habit on ${days} of the last seven days.`, page: '/productivity/habits', pageLabel: 'Habits', topics: ['your week'] }
}
export function rideLine(km: number, activities: number | null | undefined): OwnLine | null {
  if (!activities || km < MARATHON_KM) return null
  const marathons = km / MARATHON_KM
  return { kind: 'rides', text: `You covered ${n(km)} km in the last seven days. That is ${marathons < 1.95 ? 'more than a marathon' : `the length of ${times(marathons)}marathons`}.`, page: '/overview', pageLabel: 'Overview', topics: ['your week'] }
}
export function sleepLine(hours: number | null | undefined, nights: number | null | undefined): OwnLine | null {
  if (!hours || !nights || nights < 5) return null
  const total = hours * nights
  return { kind: 'sleep', text: `You slept about ${n(total)} hours over the last ${nights} nights WHOOP recorded. That is ${valueLabel(Math.round((total / 24) * 10) / 10)} whole days.`, page: '/overview', pageLabel: 'Overview', topics: ['your week'] }
}
export function pullLine(merged: number | null | undefined, busiest: string | null | undefined): OwnLine | null {
  if (!merged || merged < 5) return null
  return { kind: 'pulls', text: `You merged ${n(merged)} pull requests in the last seven days${busiest ? `, most of any day on ${busiest}` : ''}.`, page: '/dev', pageLabel: 'Dev', topics: ['your week'] }
}

const orNull = async <T>(fn: (() => Promise<T> | T) | undefined): Promise<T | null> => {
  if (!fn) return null
  try { return (await fn()) ?? null } catch { return null }
}

/** Every line the seven full days before `dayKey` make. */
export async function ownLines(readers: OwnReaders, dayKey: string, tz: string): Promise<OwnLine[]> {
  const range: Range = rangeOf(addDays(dayKey, -7), addDays(dayKey, -1), tz)
  const [chats, habits, tasks, activities, nights, pulls] = await Promise.all([
    orNull(() => readers.chats?.(range)), orNull(readers.habits), orNull(readers.doneTasks),
    orNull(() => readers.activities?.(range)), orNull(() => readers.nights?.(range)), orNull(() => readers.pulls?.(range)),
  ])
  const words = chats ? ownerMessages(chats, range).reduce((sum, m) => sum + (m.text.match(/\S+/g) || []).length, 0) : 0
  const life = lifeStats({ habits: habits?.habits ?? null, entries: habits?.entries ?? null, tasks }, range)
  const fit = fitnessStats({ activities, nights }, range)
  const dev = devStats({ pulls, threads: null, runs: null }, range, tz)
  return [
    wordLine(words), taskLine(life?.tasksDone), habitLine(life?.habitDays),
    rideLine(fit?.distanceKm ?? 0, fit?.activities), sleepLine(fit?.avgSleepHours, fit?.sleepNights),
    pullLine(dev?.mergedPrs, dev?.busiestDay),
  ].filter(Boolean)
}

/** A line as a pool entry, true for its one Feed day. */
export const ownEntry = (line: OwnLine, dayKey: string): Entry => ({
  type: 'you', id: `${line.kind}:${dayKey}`, title: line.text, topics: line.topics, keys: [`you:${line.kind}:${dayKey}`], words: '', about: [], quality: 1,
  goodUntil: dayKey, data: { text: line.text, site: 'Totem', page: line.page, pageLabel: line.pageLabel }, url: null,
})
