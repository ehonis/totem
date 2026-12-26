// The page's answers, kept while it is open so a section or a stretch of days seen a moment ago is
// drawn at once. As web/src/analytics/useReport.ts keeps them. Pure: what fetches is handed in.
import { refusal, type Report } from '../../lib/analytics/report'
import { isReport, notOurs, saysNone } from './catalog'

/** How long an answer is shown again without asking: days that are over change rarely. One with days refused is asked for again each time. */
const FRESH = { running: 60_000, over: 10 * 60_000 }
const KEPT = 80

interface Asks {
  get: (url: string) => Promise<any>
  learn: (tz: string) => void
  /** The bridge said it has no such section, so what it has is to be asked again: one 404 may be a stray. */
  doubt: () => void
  now?: () => number
}

export function createReports({ get, learn, doubt, now = Date.now }: Asks) {
  const kept = new Map<string, { report: Report; at: number }>()
  const asking = new Map<string, Promise<Report>>()
  const read = async (url: string): Promise<Report> => {
    const { answer, error } = await get(url).then((it) => ({ answer: it, error: undefined }), (it) => ({ answer: undefined, error: it }))
    if (isReport(answer)) return answer
    if (saysNone({ answer, error })) doubt()
    throw error ?? notOurs()
  }
  return {
    peek(url: string) {
      const entry = kept.get(url)
      if (!entry) return null
      return { report: entry.report, fresh: !refusal(entry.report) && now() - entry.at < (entry.report.range.partial ? FRESH.running : FRESH.over) }
    },
    ask(url: string): Promise<Report> {
      const already = asking.get(url)
      if (already) return already
      const asked: Promise<Report> = read(url).then((report) => {
        learn(report.range.tz)
        // Cleared meanwhile: whoever waits still gets it, but it is not kept over a newer one.
        if (asking.get(url) !== asked) return report
        kept.delete(url)
        kept.set(url, { report, at: now() })
        if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
        return report
      }).finally(() => { if (asking.get(url) === asked) asking.delete(url) })
      asking.set(url, asked)
      return asked
    },
    clear() { kept.clear(); asking.clear() },
  }
}
