import { amount, lineOf, rowsOf, type Report } from './report'
import { dayLabel } from './range'

export const dollars = (n: number | null) => n == null ? 'Unpriced' :
  n > 0 && n < .01 ? '<$0.01' : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

interface Entry { id: string; label: string; provider?: string; cost: number; tokens: number; priced: number }

export function usageView(report: Report, today: string) {
  const b = report.breakdowns
  const [cost, tokens, cached, savings, priced, unpriced] = ['cost', 'tokens', 'cached', 'savings', 'priced', 'unpriced'].map(id => lineOf(report, id))
  const share = (n: number | null) => cost.total && n != null ? (100 * n / cost.total).toFixed(1) + '%' : '–'
  const providers = rowsOf(report, 'cost')
  const volume = rowsOf(report, 'tokens')
  const prices = rowsOf(report, 'priced')
  const byId = (lines: typeof providers, id: string) => lines.find(l => l.id === id)!
  const lines = providers.map(l => {
    const p = byId(prices, l.id)
    const v = byId(volume, l.id)
    return { ...l, values: l.values!.map((n, i) => !p.values![i] && v.values![i] ? null : n) }
  })
  const details = providers.map(l => {
    const value = byId(prices, l.id).total ? l.total : null
    const count = b.sessions?.[l.id]
    return { id: l.id, label: l.label, value: dollars(value), sessions: count == null ? '' : amount(count) + (count === 1 ? ' session' : ' sessions'),
      note: [value == null ? '' : share(value) + ' of cost', amount(byId(volume, l.id).total, 'tokens') + ' tokens'].filter(Boolean).join(' · ') }
  })
  const days: Entry[] = report.dates.flatMap((day, i) => tokens.values![i] == null ? [] : [{
    id: day, label: dayLabel(day, today), tokens: tokens.values![i]!, cost: cost.values![i]!, priced: priced.values![i]!,
  }]).reverse()
  const breakdown = (by: 'models' | 'days') => {
    const entries = by === 'days' ? days : b.models as Entry[]
    const metric = (row: Entry) => cost.total ? row.cost : row.tokens
    const peak = entries.reduce((max, row) => Math.max(max, metric(row)), 0)
    return entries.map(row => {
      const value = row.priced || !row.tokens ? row.cost : null
      return { ...row, value: dollars(value), share: share(value), volume: amount(row.tokens, 'tokens'), bar: peak ? metric(row) / peak : 0 }
    })
  }
  const parts = (of: Record<string, number>, labels: Record<string, string>) => Object.entries(labels)
    .filter(([key]) => of[key] > .00001).map(([key, label]) => ({ id: key, label, value: dollars(of[key]), weight: of[key] }))
  const sessions = b.sessions && Object.values<number>(b.sessions).reduce((a, v) => a + v, 0)
  const headline = [sessions == null ? '' : amount(sessions) + (sessions === 1 ? ' session' : ' sessions'),
    b.machines + ' of ' + b.configured + (b.configured === 1 ? ' computer' : ' computers'), 'API estimate'].filter(Boolean).join(' · ')
  const warning = [b.limitedBefore ? 'Some computers only have usage from ' + dayLabel(b.limitedBefore, today) + '.' : '', unpriced.total ? amount(unpriced.total) + (unpriced.total === 1 ? ' record has' : ' records have') + ' no price. All tokens are included.' : ''].filter(Boolean).join(' ')
  const figures = ['tokens', 'cached', 'input', 'writes', 'output'].map(id => {
    const line = lineOf(report, id)
    return { line, label: line.label, value: amount(line.total, 'tokens') }
  })
  const missingPrices = b.pricedCache < (cached.total ?? 0)
  const unknown = missingPrices && !b.pricedCache
  const partial = missingPrices && !unknown
  return {
    cost: priced.total ? cost : { ...cost, previousTotal: null }, estimate: dollars(priced.total ? cost.total : null), headline, warning, details, lines, volume, breakdown, figures,
    savings: {
      line: unknown ? { ...savings, previousTotal: null } : savings, label: savings.label,
      value: unknown ? 'Unknown' : dollars(savings.total) + (partial && savings.previousTotal != null ? ' (partial)' : ''),
      note: partial && savings.previousTotal == null ? 'Partial estimate' : undefined,
    },
    types: parts(b.types, { input: 'Input', cacheRead: 'Cache read', cacheWrite: 'Cache write', output: 'Output', other: 'Other' }),
    speed: parts(b.speed, { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultrafast' }),
    premium: b.premium ? 'Premium ' + dollars(b.premium) : '',
  }
}
