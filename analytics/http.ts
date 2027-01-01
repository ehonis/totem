// analytics/http.ts — GET /api/analytics/<section>?from=&to=&compare=previous
//
// Read-only, behind the dashboard's sign-in like every /api route. `sections` lists them, so an
// iPhone app newer than its bridge offers only what this one can answer. docs/analytics.md.
import type { Analytics } from './index.ts'
import { parseRange } from './range.ts'
import { SECTIONS } from './sections/index.ts'

export function createAnalyticsHandler({ analytics, tz, send, log = () => {}, now = Date.now }: {
  analytics: Pick<Analytics, 'report'>
  tz: string
  send: (req: any, res: any, code: number, body: any) => unknown
  log?: (...args: any[]) => void
  now?: () => number
}) {
  /** False when the path is not a section's, for the caller to go on with. */
  return async (req: any, res: any, path: string) => {
    const section = /^\/api\/analytics\/([a-z0-9-]+)$/.exec(path)?.[1]
    if (req.method !== 'GET' || !section) return false
    if (section === 'sections') return send(req, res, 200, { sections: Object.keys(SECTIONS) })
    const query = new URL(req.url, 'http://x').searchParams
    // The iPhone app and older dashboards ask for tools by a number of days.
    if (section === 'tools' && !query.has('from') && !query.has('to')) return false
    if (!Object.hasOwn(SECTIONS, section)) return send(req, res, 404, { error: 'unknown section' })
    let range
    try { range = parseRange({ from: query.get('from'), to: query.get('to'), compare: query.get('compare') }, { now: now(), tz }) } catch (error) {
      return send(req, res, 400, { error: error.message })
    }
    try {
      return send(req, res, 200, await analytics.report(section, range, query))
    } catch (error) {
      log(`analytics ${section} failed`, error?.message || error)
      return send(req, res, 500, { error: 'This section could not be worked out. The bridge’s log says why.' })
    }
  }
}
