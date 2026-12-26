// What the reports' grids and lists say, worked out from an answer. Pure, like report.ts.
import { addDays, dayLabel, monthLabel } from '../range'
import { listed, type Report } from '../report'

/** A weekday's messages by hour, over the finished days of it that were recorded. */
export interface Weekday { weekday: number; days: number; hours: number[] }

/** The hour with the most messages on an average day of its weekday; null when there were none. */
export function busiest(rows: Weekday[]) {
  let top: { weekday: number; days: number; hour: number; average: number } | null = null
  for (const { weekday, days, hours } of rows) {
    if (!days) continue
    hours.forEach((n, hour) => { if (n && n / days > (top?.average ?? 0)) top = { weekday, days, hour, average: n / days } })
  }
  return top as { weekday: number; days: number; hour: number; average: number } | null
}

export interface Cell { project: string; label: string; model: string; replies: number }
export const UNNAMED = 'Not recorded'

/** Projects by models: the largest of each, and the rest of each as one. Replies with no model come last. */
export function byProject(cells: Cell[], mostProjects: number, mostModels: number) {
  const add = (sums: Map<string, number>, id: string, n: number) => sums.set(id, (sums.get(id) ?? 0) + n)
  const models = new Map<string, number>()
  const projects = new Map<string, number>()
  for (const c of cells) { add(models, c.model, c.replies); add(projects, c.project, c.replies) }
  const ranked = (sums: Map<string, number>) => [...sums].sort((a, b) => b[1] - a[1]).map(([id]) => id)
  const fold = (ids: string[], most: number) => ids.length > most ? [ids.slice(0, most - 1), ids.slice(most - 1)] : [ids, []]
  const named = ranked(models).filter((m) => m !== UNNAMED)
  const last = models.has(UNNAMED) ? [UNNAMED] : []
  const [columns, otherModels] = fold(named, mostModels - last.length)
  const [rows, otherProjects] = fold(ranked(projects), mostProjects)
  const count = (inProjects: string[], inModels: string[]) => cells.reduce((n, c) => inProjects.includes(c.project) && inModels.includes(c.model) ? n + c.replies : n, 0)
  const groups = [...columns.map((m) => ({ label: m, models: [m] })), ...(otherModels.length ? [{ label: `${otherModels.length} others`, models: otherModels }] : []), ...last.map((m) => ({ label: m, models: [m] }))]
  const row = (id: string, label: string, of: string[]) => ({ id, label, total: of.reduce((n, p) => n + projects.get(p)!, 0), replies: groups.map((g) => count(of, g.models)) })
  return {
    models: groups,
    projects: [...rows.map((p) => row(p, cells.find((c) => c.project === p)!.label, [p])), ...(otherProjects.length ? [row('rest', `${otherProjects.length} others`, otherProjects)] : [])],
  }
}

/** `missing`: the ids of the connections that leave it short. */
export interface Month { month: string; spending: number | null; complete: boolean; missing: string[] }
export interface Connection { id: string; name: string; since: string; until: string | null }

/**
 * One sentence for each connection whose records begin or end inside or before these days, naming the
 * months that leaves short. None for the only one: its days are the report's, whose footer says the same.
 */
export function shortMonths(report: Report, today: string): string[] {
  const { from, to } = report.range
  const months = (report.breakdowns.months ?? []) as Month[]
  // Today is not over, so a connection read yesterday is not behind (docs/analytics.md → Spending).
  const last = to === today ? addDays(to, -1) : to
  const connections = (report.breakdowns.connections ?? []) as Connection[]
  return connections.length < 2 ? [] : connections.flatMap((c) => {
    const ends = [c.since > from && `before ${dayLabel(c.since, today)}`, c.until && c.until < last && `after ${dayLabel(c.until, today)}`].filter(Boolean)
    if (!ends.length) return []
    const short = months.filter((m) => m.missing.includes(c.id)).map((m) => monthLabel(m.month, today))
    const named = short.length > 4 ? [...short.slice(0, 1), `${short.length - 1} more months`] : short
    return `${c.name} has no data ${ends.join(' or ')}${short.length ? `, so ${listed(named)} ${short.length > 1 ? 'are' : 'is'} short` : ''}.`
  })
}

/** The connections that leave a month short, by name; two of one name are named once. */
export const namesMissing = (report: Report, month: Month) =>
  listed([...new Set(((report.breakdowns.connections ?? []) as Connection[]).filter((c) => month.missing.includes(c.id)).map((c) => c.name))])
