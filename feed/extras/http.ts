/**
 * The card extras' routes (docs/feed.md → Extras), mounted beside feed/http.ts behind
 * the dashboard's auth check. Each is the owner's request on one card; none spends a
 * refresh or makes a card.
 *
 *   POST /api/feed/cards/:id/explain    "Explain like I'm busy": one paragraph
 *   POST /api/feed/cards/:id/collapse   three key points of a long thread, video or read
 *   POST /api/feed/cards/:id/memory     append the card to the notes repo
 *   POST /api/feed/cards/:id/task       the card as a local task (long-press menu)
 *
 * Each answers the card's extras (`offers`, `explain`, `points`, `saved`).
 */
import { FeedError } from '../service.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }
const decode = (v) => { try { return decodeURIComponent(v) } catch { throw new FeedError('INVALID_PATH', 'Malformed identifier.') } }

export function createFeedExtrasHttpHandler({ extras, authMethod = (_req) => 'unknown' }: { extras: any; authMethod?: (req: any) => string }) {
  if (!extras) throw new TypeError('createFeedExtrasHttpHandler requires extras')
  return async function feedExtrasHttpHandler(req, res, url: URL = new URL(req.url, 'http://localhost')) {
    const path = url.pathname.replace(/\/+$/, '')
    const m = /^\/api\/feed\/cards\/([^/]+)\/(explain|collapse|memory|task)$/.exec(path)
    if (!m || req.method !== 'POST') return false
    const ctx = { actor: 'owner', auth: authMethod(req) || 'unknown' }
    try {
      const id = decode(m[1])
      const run = { explain: extras.explain, collapse: extras.collapse, memory: extras.saveToMemory, task: extras.saveAsTask }[m[2]]
      send(res, 200, await run(id, ctx))
    } catch (error) {
      if (!(error instanceof FeedError)) throw error
      send(res, error.status, { error: { code: error.code, message: error.message } })
    }
    return true
  }
}
