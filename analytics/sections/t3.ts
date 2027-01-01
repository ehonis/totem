import { addDays } from '../../dates/day-keys.ts'
import { createReport } from '../report.ts'
import type { Section } from '../sources.ts'

interface Bucket {
  day: string
  provider: string
  model: string
  sourcePath?: string
  totals: { uncachedInputTokens: number; cachedInputTokens: number; cacheCreationTokens: number; outputTokens: number }
  records: number
  unpricedRecords: number
  costUsd: number
  cacheSavingsUsd: number
  costSource?: string
  pricedCachedInputTokens?: number
  categoryCostUsd?: { input: number; cacheRead: number; cacheWrite: number; output: number }
  fastCostUsd?: number
  ultrafastCostUsd?: number
  speedPremiumUsd?: number
}

interface Source {
  fingerprint: { provider: string; hostId: string; resolvedHomePath: string; volumeId: string; physicalSourceId?: string }
  status: 'ok' | 'partial' | 'failed' | 'missing'
  refreshing?: boolean
  distinctSessions: number
}

interface Summary {
  contractVersion: number
  readAt: string
  timeZone: string
  sinceDay: string
  untilDay: string
  sources: Source[]
  buckets: Bucket[]
}

export const supportsUsage = (version: number) => [4, 5, 6].includes(version)

export interface Machine { days: number | 'unlimited'; summaries: Summary[] }

const providers = new Map(Object.entries({
  pi: 'Pi', muse: 'Muse', githubCopilot: 'GitHub Copilot',
  claude: 'Claude Code', codex: 'Codex', cursor: 'Grok Build', antigravity: 'Antigravity', opencode: 'OpenCode', grok: 'Grok',
}))

// T3 Code's packages/shared/src/usageMerge.ts claims each directory or shared account once.
// A newer partial scan contributes only cells absent from the complete scan.
function merge(summaries: (Summary & { retainedFrom: string })[]) {
  const scans = summaries.flatMap(summary => summary.sources.filter(s => ['ok', 'partial', 'failed'].includes(s.status)).map(source => {
    const { provider, hostId, volumeId, resolvedHomePath, physicalSourceId } = source.fingerprint
    const key = JSON.stringify([provider, hostId, volumeId, resolvedHomePath])
    const physical = physicalSourceId && JSON.stringify([provider, physicalSourceId])
    const buckets = summary.buckets.filter(b => b.provider === provider && (b.sourcePath === resolvedHomePath ||
      (b.sourcePath === undefined && summary.sources.filter(s => s.fingerprint.provider === provider).length === 1)))
    return { ...source, key, physical, provider, buckets, at: Date.parse(summary.readAt), retainedFrom: summary.retainedFrom }
  }))
  const aliases = new Map<string, string>()
  const root = (key: string) => {
    while (aliases.has(key)) key = aliases.get(key)!
    return key
  }
  for (const { key, physical } of scans) if (physical && root(key) !== root(physical)) aliases.set(root(key), root(physical))
  const priority = ['ok', 'partial', 'failed']
  scans.sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status) || b.at - a.at)
  const sessions = new Map<string, number>()
  const buckets: Bucket[] = []
  let partial = summaries.some(s => s.sources.some(source => source.refreshing))
  for (const [owner, ...others] of Map.groupBy(scans, s => root(s.key)).values()) {
    partial ||= owner.status !== 'ok'
    let count = owner.distinctSessions
    const cell = (b: Bucket) => JSON.stringify([b.day, b.model])
    const seen = new Set(owner.buckets.map(cell))
    buckets.push(...owner.buckets)
    // A shared account can be retained longer on a second machine. Only fill days
    // outside the newer scan's window, even if it recorded zero for a model.
    let coveredFrom = owner.retainedFrom
    for (const scan of others) {
      const supplement = owner.status === 'ok' && scan.status === 'partial' && scan.at > owner.at
      const older = scan.retainedFrom < coveredFrom
      if (older && scan.status !== 'ok') partial = true
      if (scan.status === 'failed') continue
      if (!supplement && !older) continue
      for (const b of scan.buckets) {
        if ((!supplement && b.day >= coveredFrom) || seen.has(cell(b))) continue
        seen.add(cell(b))
        buckets.push(b)
        count = Math.max(count, scan.distinctSessions)
      }
      if (older) coveredFrom = scan.retainedFrom
    }
    sessions.set(owner.provider, (sessions.get(owner.provider) ?? 0) + count)
  }
  return { buckets, sessions, partial }
}

export const t3Usage: Section = (range, { input }) => {
  const machines: (Machine | null)[] = input.machines ?? []
  const valid = (s: Summary, window: { from: string; to: string }) => supportsUsage(s?.contractVersion) &&
    s.timeZone === range.tz && s.sinceDay === window.from && s.untilDay === window.to &&
    Array.isArray(s.sources) && Array.isArray(s.buckets)
  const available = machines.filter((m): m is Machine => !!m && valid(m.summaries?.[0], range) &&
    (m.days === 'unlimited' || Number.isSafeInteger(m.days) && m.days > 0))
  const firstDay = (m: Machine) => m.days === 'unlimited' ? '0001-01-01' : addDays(range.today, 1 - m.days)
  const retained = (m: Machine, i: number) => {
    const s = m.summaries[i]
    const retainedFrom = firstDay(m)
    return { ...s, retainedFrom: retainedFrom < s.sinceDay ? s.sinceDay : retainedFrom, buckets: s.buckets.filter(b => b.day >= retainedFrom && b.day >= s.sinceDay && b.day <= s.untilDay) }
  }
  const starts = available.map(firstDay).sort()
  const current = merge(available.map(m => retained(m, 0)))
  const previous = merge(available.flatMap(m => range.previous && valid(m.summaries[1], range.previous) ? [retained(m, 1)] : []))
  const incomplete = current.partial || available.length < machines.length
  const mixed = starts[0] < starts.at(-1) && range.from < starts.at(-1)
  const compare = !incomplete && range.previous && !(range.partial && range.days === 1)
  const retainedPrevious = compare && range.previous.from >= starts.at(-1)
  const comparisonFailed = retainedPrevious && (previous.partial || available.some(m => !valid(m.summaries[1], range.previous)))
  const unsupported = machines.some(m => m?.summaries?.[0] && !supportsUsage(m.summaries[0].contractVersion))
  const note = unsupported ? 'T3 Code did not answer with a supported usage version.' :
    incomplete ? 'T3 Code did not answer in full.' :
    comparisonFailed ? 'T3 Code did not answer for the comparison period.' : null
  const report = createReport(retainedPrevious && !comparisonFailed ? range : { ...range, previous: null }, {
    since: starts[0], basis: 'complete-days', note,
  })
  const cost = report.series('cost', 'API estimate', 'usd', { digits: 6 })
  const tokens = report.series('tokens', 'Processed tokens', 'tokens')
  const cached = report.series('cached', 'Cached input', 'tokens')
  const inputTokens = report.series('input', 'Uncached input', 'tokens')
  const writes = report.series('writes', 'Cache writes', 'tokens')
  const output = report.series('output', 'Output', 'tokens')
  const savings = report.series('savings', 'Cache savings', 'usd', { digits: 6 })
  const priced = report.series('priced', 'Priced records', 'records')
  const unpriced = report.series('unpriced', 'Unpriced records', 'records')
  const types = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  let fast = 0, ultrafast = 0, premium = 0, total = 0, pricedCache = 0
  let missingSavings = false
  const rows = new Map<string, { id: string; label: string; provider: string; tokens: number; cost: number; priced: number }>()
  for (const b of [...previous.buckets, ...current.buckets]) {
    const { day, provider, model, totals: t } = b
    if (!report.recorded(day) || day > range.to) continue
    const processed = t.uncachedInputTokens + t.cachedInputTokens + t.cacheCreationTokens + t.outputTokens
    tokens.add(day, processed)
    cost.add(day, b.costUsd)
    cached.add(day, t.cachedInputTokens)
    inputTokens.add(day, t.uncachedInputTokens)
    writes.add(day, t.cacheCreationTokens)
    output.add(day, t.outputTokens)
    savings.add(day, b.cacheSavingsUsd)
    priced.add(day, b.records - b.unpricedRecords)
    unpriced.add(day, b.unpricedRecords)
    const split = b.categoryCostUsd
    const known = !b.unpricedRecords && (split ? b.costUsd - split.input - split.output - split.cacheRead - split.cacheWrite < 1e-5 : b.costSource === 'modelPriced')
    const pricedTokens = b.pricedCachedInputTokens ?? (known ? t.cachedInputTokens : 0)
    missingSavings ||= pricedTokens < t.cachedInputTokens && (!range.partial || (day !== range.to && day !== range.previous?.to))
    if (day < range.from) continue
    const name = providers.get(provider) ?? provider
    for (const [group, value, unit] of [['cost', b.costUsd, 'usd'], ['tokens', processed, 'tokens'], ['priced', b.records - b.unpricedRecords, 'records']] as const) {
      report.row(group, provider, name, unit, { values: true, digits: unit === 'usd' ? 6 : 0, compareFrom: range.from }).add(day, value)
    }
    const id = JSON.stringify([provider, model])
    const row = rows.get(id) ?? { id, label: model, provider, tokens: 0, cost: 0, priced: 0 }
    row.tokens += processed
    row.cost += b.costUsd
    row.priced += b.records - b.unpricedRecords
    rows.set(id, row)
    total += b.costUsd
    fast += b.fastCostUsd ?? 0
    ultrafast += b.ultrafastCostUsd ?? 0
    premium += b.speedPremiumUsd ?? 0
    if (b.categoryCostUsd) for (const key of Object.keys(types)) types[key] += b.categoryCostUsd[key]
    pricedCache += pricedTokens
  }
  Object.assign(report.breakdowns, {
    models: [...rows.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
    types: { ...types, other: Math.max(0, total - Object.values(types).reduce((a, b) => a + b)) },
    speed: { standard: Math.max(0, total - fast - ultrafast), fast, ultrafast }, premium, pricedCache,
    sessions: starts.at(-1) <= range.from ? Object.fromEntries(current.sessions) : null,
    machines: available.length, configured: machines.length, partial: incomplete,
    comparisonMissing: !!compare && !retainedPrevious && starts[0] < starts.at(-1),
    comparisonFailed: !!comparisonFailed,
    limitedBefore: mixed ? starts.at(-1) : null,
  })
  const result = report.done()
  if (result.series.some(l => l.id === unpriced.id && ((l.compared ?? l.total) || l.previousTotal))) {
    for (const line of result.series) if (line.unit === 'usd') line.previousTotal = null
  }
  if (missingSavings) result.series.find(l => l.id === savings.id)!.previousTotal = null
  return result
}
