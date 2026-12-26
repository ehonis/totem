// analytics/sources.ts — what a section reads from. All of it is read on the worker's
// thread, except `input`: what only the bridge holds, gathered by it for the request.
import type { DatabaseSync } from 'node:sqlite'
import { addDays } from '../dates/day-keys.ts'
import type { DateRange } from './range.ts'
import { dayStart, localClock } from './range.ts'
import type { Report } from './report.ts'
import type { Rollup } from './rollup.ts'

/** Where the logs and stores are. */
export interface Files {
  threads: string
  rollup: string
  usageLog: string
  toolLog: string
  activityLog: string
  todos: string
  history: string
  fleetConfig: string
  fleetHistory: string
}

export interface Sources {
  files: Files
  clock: ReturnType<typeof localClock>
  rollup: () => Rollup
  /** Opened read-only for this request and closed after it; null when there is none yet. */
  todos: () => DatabaseSync | null
  history: () => DatabaseSync | null
  input: any
}

export type Section = (range: DateRange, sources: Sources) => Report | Promise<Report>

/** The instants a request covers, the days it is compared with included. */
export function span(range: DateRange, lead = 0) {
  return {
    from: dayStart(addDays(range.previous?.from ?? range.from, -lead), range.tz),
    to: Math.min(range.now, dayStart(addDays(range.to, 1), range.tz) - 1),
  }
}

/** Projects and folders by id, as the bridge sends them: `{ id, name, parentId }`. */
export function places(projects: { id: string; name: string; parentId?: string | null }[] = []) {
  const byId = new Map(projects.map((p) => [p.id, p]))
  const name = (id: string | null | undefined, none: string) => {
    if (!id) return none
    const own = byId.get(id)
    if (!own) return 'Deleted project'
    const parent = own.parentId ? byId.get(own.parentId) : null
    return parent ? `${parent.name} › ${own.name}` : own.name
  }
  return {
    name,
    /** Where a chat's work counts: its project, or which of the chats outside one. */
    ofChat(row: { chat: string; project: string | null; kind?: string }): [string, string] {
      if (row.project) return [row.project, name(row.project, '')]
      if (row.kind === 'voice') return ['voice', 'Voice']
      if (row.chat.startsWith('totem-')) return ['totems', 'Totems']
      return ['home', 'Home']
    },
  }
}

/** The local day of a time, or null when there is none. */
export const dayOf = (clock: Sources['clock'], ms: number | null | undefined) => ms ? clock(ms).day : null

export const earliest = (...days: (string | null | undefined)[]) => days.filter(Boolean).sort()[0] ?? null
export const latest = (...days: (string | null | undefined)[]) => days.filter(Boolean).sort().at(-1) ?? null
