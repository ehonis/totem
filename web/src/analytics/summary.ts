// What the Overview says of each section: its headline figures, what in it may have moved, and
// which of those moves are worth telling. Pure, and the iPhone app's copy is this file byte for byte.
import { addUp, habitName, lineOf, rowsOf, weightOf, type Line, type Report } from './report'

/** `of` names the total a line is one part of: the two share a place. */
export interface Mover { label: string; line: Line; of?: string }

export type SummaryId = 'tools' | 'activity' | 'habits' | 'ai' | 'cliproxy' | 'dev'
export interface Summary {
  /** The page it opens. */
  id: SummaryId
  label: string
  /** The section of the bridge's API it reads. */
  asks: string
  /** The figures that stand for the section; the first is the one drawn. */
  figures: (r: Report) => { label: string; line: Line }[]
  /** Everything in it that may be worth saying has moved; none for a section that is only summed up. */
  movers?: (r: Report) => Mover[]
}

const series = (r: Report, ...ids: [string, string][]) => ids.map(([id, label]) => ({ label, line: lineOf(r, id) }))
const rows = (r: Report, name: string, of: string, label: (l: Line, all: Line[]) => string): Mover[] => rowsOf(r, name).filter((l) => !l.hidden && !l.archived).map((line, _, all) => ({ label: label(line, all), line, of }))
const ASKED = ['chats', 'phone', 'speaker', 'apps', 'drafts']

/** The Overview's rows, in order. CLIProxy's is only for an install that has it. */
export const SUMMARIES: Summary[] = [
  { id: 'tools', label: 'MCP tools', asks: 'tools', figures: (r) => series(r, ['calls', 'Calls'], ['errors', 'Failed'], ['averageMs', 'Average time']), movers: (r) => [...series(r, ['calls', 'Tool calls'], ['errors', 'Failed tool calls']), ...rows(r, 'tools', 'calls', (l) => `Calls to ${l.label}`)] },
  { id: 'activity', label: 'Activity', asks: 'activity',
    figures: (r) => [{ label: 'Requests', line: addUp('asked', 'Requests', 'requests', ASKED.map((id) => lineOf(r, id))) }, ...series(r, ['tasksDone', 'Tasks finished'], ['jobs', 'Background jobs'])],
    movers: (r) => series(r, ['chats', 'Chats'], ['phone', 'Phone requests'], ['speaker', 'Speaker requests'], ['apps', 'Requests from connected apps'], ['jobs', 'Background jobs'], ['tasksDone', 'Tasks finished'], ['tasksAdded', 'Tasks added'], ['events', 'Events created']) },
  { id: 'habits', label: 'Habits', asks: 'habits', figures: (r) => series(r, ['done', 'Habits done'], ['rate', 'Daily habits kept']), movers: (r) => [...series(r, ['rate', 'Daily habits kept'], ['done', 'Habits done']), ...rows(r, 'habits', 'done', habitName)] },
  { id: 'ai', label: 'AI usage', asks: 'ai-usage', figures: (r) => series(r, ['replies', 'Replies'], ['output', 'Tokens written'], ['input', 'Tokens read']), movers: (r) => [...series(r, ['replies', 'Replies'], ['output', 'Tokens written']), ...rows(r, 'accounts', 'replies', (l) => `Replies from ${l.label}`)] },
  { id: 'cliproxy', label: 'CLIProxy', asks: 'limits', figures: (r) => [...series(r, ['hits', 'Limits reached']), ...r.series.filter((l) => l.provider).map((line) => ({ label: String(line.label).replace(/ fully/, ''), line }))].slice(0, 3), movers: (r) => series(r, ['hits', 'Limits reached']) },
  { id: 'dev', label: 'Development', asks: 'development', figures: (r) => series(r, ['merged', 'Merged']) },
]

/** How many moves the list tells. */
export const MOST = 5

/** The moves worth telling, largest first: at most two from one section, and a total or one of its parts but not both. */
export function whatChanged(parts: { id: SummaryId; label: string; movers: Mover[] }[], most = MOST) {
  const all = parts.flatMap(({ id, label: section, movers }) => {
    const told = new Set<string>()
    return movers.map((m) => ({ ...m, id, section, weight: weightOf(m.line) }))
      .filter((m) => m.weight > 0).sort((a, b) => b.weight - a.weight)
      .filter(({ of, line }) => !told.has(of ?? line.id) && told.add(of ?? line.id)).slice(0, 2)
  })
  return all.sort((a, b) => b.weight - a.weight).slice(0, most)
}
