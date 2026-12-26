// sources/http.ts — the `/api/sources` adapter.
//
// Behind the /api/* auth gate:
//   GET /api/sources                       every source's health
//   GET /api/sources/runs?source=<id>      one source's newest runs (ids hold ':', so a query param)
import { describeSourceId } from './health.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }

/**
 * The health payload, shared by the route and anything else that wants it.
 *
 * `goals` (empty) is on each source and the payload for an iPhone app built before #555,
 * whose Connections screen reads them. Drop with http/retired.ts.
 */
export function sourceHealthPayload({ runs, now = () => Date.now() }: { runs: any; now?: () => number }) {
  const sources = runs.health().map((h) => {
    const { notifiedAt, ...shown } = h
    return { ...shown, ...describeSourceId(h.source), goals: [] }
  })
  return {
    generatedAt: new Date(now()).toISOString(),
    // Set when the run log could not be opened: health is off until a restart.
    disabled: runs.disabled ? runs.reason || 'the run log could not be opened' : null,
    sources,
    goals: [],
  }
}

export function createSourceHttpHandler({ runs, now }: { runs: any; now?: () => number }) {
  return async function sourceHttpHandler(req, res, url) {
    const path = url.pathname
    if (path !== '/api/sources' && !path.startsWith('/api/sources/')) return false
    if (req.method !== 'GET') { send(res, 405, { error: 'GET only' }); return true }
    if (path === '/api/sources') {
      send(res, 200, sourceHealthPayload({ runs, now }))
      return true
    }
    if (path === '/api/sources/runs') {
      const source = url.searchParams.get('source')
      if (!source) { send(res, 400, { error: 'source is required' }); return true }
      send(res, 200, { source, runs: runs.runs(source, { limit: url.searchParams.get('limit') }) })
      return true
    }
    send(res, 404, { error: 'not found' })
    return true
  }
}
