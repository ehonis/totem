export type Stats = {
  name: string
  calls: number
  errors: number
  elapsed: number
  timed: number
  daily: number[]
  failed: number[]
  hours: number[]
  sources: Record<string, number>
}

const average = (row: Stats) => row.timed ? row.elapsed / row.timed : 0
export const rate = (row: Stats) => row.calls ? row.errors / row.calls : 0
export const percent = (n: number) => n > 0 && n < .001 ? '<0.1%' : (100 * n).toFixed(1) + '%'
export const sources: Record<string, string> = { Chat: 'Chat controls', Automation: 'Background checks', Gateway: 'MCP gateway' }

export function duration(row: Stats) {
  if (!row.timed) return '—'
  const ms = average(row)
  if (ms >= 3600000) return (ms / 3600000).toFixed(1) + ' h'
  if (ms >= 60000) return (ms / 60000).toFixed(1) + ' min'
  return ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : Math.round(ms) + ' ms'
}

export function rankTools(tools: Stats[], query: string, sort: string) {
  const search = query.trim().toLowerCase()
  const filtered = tools.filter(t => t.name.toLowerCase().includes(search))
  const measure = (t: Stats) => sort === 'errors' ? t.errors : sort === 'rate' ? rate(t) : sort === 'time' ? average(t) : t.calls
  filtered.sort((a, b) => measure(b) - measure(a))
  const largest = filtered.length ? measure(filtered[0]) : 0
  return { filtered, measure, largest }
}
