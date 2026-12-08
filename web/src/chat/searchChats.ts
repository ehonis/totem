// Searching every chat by name, T3 Code's way (its command palette's thread
// search): what is typed is matched against each chat's title and where it lives,
// whichever project, folder or shelf it is on. Pure (the title comes from
// store.ts threadTitle, passed in); ThreadSearch.tsx draws it.
//
// Nothing typed: the latest chats. Something typed: chats whose title or place
// holds every word, a title match ahead of a place match, an exact title ahead of
// one that starts with the words ahead of one that merely contains them, then the
// latest first.
import type { ChatThread, Project } from './types'
import { activeAt, isSnoozed, settledAt } from './settle'
import { placeLabel } from './sidebar'

export const RECENT_LIMIT = 12
export const RESULT_LIMIT = 60

export interface ThreadHit {
  t: ChatThread
  title: string
  /** "Project › Folder", or '' at Home. */
  place: string
  /** The shelf it is on, when it is off the main list. */
  shelf: 'snoozed' | 'settled' | null
  at: number
}

export const normalizeSearch = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()

/** A chat worth finding: written in, and not a totem's own (those live on the Totems page). */
const searchable = (t: ChatThread) => !t.totemId && (t.messages.length > 0 || (t.messageCount ?? 0) > 0)

function rank(title: string, place: string, q: string, words: string[]): number {
  if (!words.every((w) => title.includes(w) || place.includes(w))) return -1
  if (title === q) return 6
  if (title.startsWith(q)) return 5
  if (title.includes(q)) return 4
  if (words.every((w) => title.includes(w))) return 3
  if (place.includes(q)) return 2
  return 1
}

export function searchThreads(
  threads: ChatThread[],
  projects: Project[],
  query: string,
  o: { now: number; autoDays: number; limit?: number; titleOf: (t: ChatThread) => string },
): ThreadHit[] {
  const q = normalizeSearch(query)
  const words = q ? q.split(' ') : []
  const hits: Array<ThreadHit & { score: number }> = []
  for (const t of threads) {
    if (!searchable(t)) continue
    const title = o.titleOf(t)
    const place = placeLabel(t, projects)
    const score = words.length ? rank(normalizeSearch(title), normalizeSearch(place), q, words) : 0
    if (score < 0) continue
    const shelf = isSnoozed(t, o.now) ? 'snoozed' : settledAt(t, o.now, o.autoDays) ? 'settled' : null
    hits.push({ t, title, place, shelf, at: activeAt(t, o.now), score })
  }
  hits.sort((a, b) => b.score - a.score || b.at - a.at || a.t.id.localeCompare(b.t.id))
  return hits.slice(0, o.limit ?? (words.length ? RESULT_LIMIT : RECENT_LIMIT)).map(({ score: _score, ...hit }) => hit)
}
