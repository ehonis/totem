// analytics/insights.ts — the sentences a section may say, and when it may not.
//
// Only a finding that held up over months of real days is here at all; docs/analytics.md
// lists what was tried and dropped. Each still has to hold in the days asked about.
import type { Insight } from './report.ts'

/** Fewer days than this is a coincidence, not a tendency. */
export const MIN_DAYS = 30
/** One in twenty by chance alone, two-sided. */
const SIGNIFICANT = 1.96

function ranks(values: number[]) {
  const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0])
  const out: number[] = []
  for (let i = 0; i < order.length;) {
    let j = i
    while (j < order.length && order[j][0] === order[i][0]) j++
    for (let k = i; k < j; k++) out[order[k][1]] = (i + j - 1) / 2
    i = j
  }
  return out
}

/** Spearman's rank correlation; null when either side never varies. */
export function rankCorrelation(pairs: [number, number][]) {
  const [a, b] = [ranks(pairs.map((p) => p[0])), ranks(pairs.map((p) => p[1]))]
  const mean = (pairs.length - 1) / 2
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < pairs.length; i++) {
    ab += (a[i] - mean) * (b[i] - mean)
    aa += (a[i] - mean) ** 2
    bb += (b[i] - mean) ** 2
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : null
}

/** Said only when there are enough days and the two rise together more than chance would explain. */
export function risesTogether({ id, pairs, text }: { id: string; pairs: [number, number][]; text: (n: number) => string }): Insight | null {
  const n = pairs.length
  if (n < MIN_DAYS) return null
  const rho = rankCorrelation(pairs)
  if (rho === null || rho * Math.sqrt(n - 1) < SIGNIFICANT) return null
  return { id, text: text(n), n }
}
