/**
 * Weekly Wrapped's routes (docs/feed.md → Wrapped), mounted beside feed/http.ts behind
 * the dashboard's auth check. None spends a refresh or makes a card.
 *
 *   GET  /api/feed/wrapped                          this week's Sunday wrap (once built) and the parts
 *   POST /api/feed/wrapped {part}                   a wrap now: one part or `week`; { wrap } or { refused }
 *   POST /api/feed/wrapped/suggestions/:id/apply    accept a suggestion: its task or note is made, once
 *   POST /api/feed/wrapped/suggestions/:id/decline  turn it down
 *
 * Both are the owner's (approval routes) and read no body: what `apply` makes was fixed
 * when the wrap was built.
 */
import { FeedError } from '../service.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }
const decode = (v) => { try { return decodeURIComponent(v) } catch { throw new FeedError('INVALID_PATH', 'Malformed identifier.') } }

async function readJson(req, maxBytes) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > maxBytes) throw new FeedError('BODY_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413)
    chunks.push(chunk)
  }
  if (!bytes) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new FeedError('INVALID_JSON', 'Request body must be valid JSON.') }
}

export function createWrappedHttpHandler({ wrapped, authMethod = (_req) => 'unknown' }: { wrapped: any; authMethod?: (req: any) => string }) {
  if (!wrapped) throw new TypeError('createWrappedHttpHandler requires wrapped')
  return async function wrappedHttpHandler(req, res, url: URL = new URL(req.url, 'http://localhost')) {
    const path = url.pathname.replace(/\/+$/, '')
    if (path !== '/api/feed/wrapped' && !path.startsWith('/api/feed/wrapped/')) return false
    const ctx = { actor: 'owner', auth: authMethod(req) || 'unknown' }
    try {
      if (path === '/api/feed/wrapped' && req.method === 'GET') return send(res, 200, await wrapped.state()), true
      if (path === '/api/feed/wrapped' && req.method === 'POST') return send(res, 200, await wrapped.ask((await readJson(req, 4_000)).part, ctx)), true
      const m = /^\/api\/feed\/wrapped\/suggestions\/([^/]+)\/(apply|decline)$/.exec(path)
      if (m && req.method === 'POST') return send(res, 200, await wrapped[m[2]](decode(m[1]), ctx)), true
      send(res, 404, { error: { code: 'NOT_FOUND', message: 'No such Wrapped route.' } })
    } catch (error) {
      if (!(error instanceof FeedError)) throw error
      send(res, error.status, { error: { code: error.code, message: error.message } })
    }
    return true
  }
}
