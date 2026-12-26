/**
 * The authenticated `/api/feed*` adapter, mounted in bridge.ts behind the
 * dashboard's auth check. Thin: every rule (the daily allowance above all) lives
 * in feed/service.ts, which also writes the audit line.
 *
 *   GET    /api/feed                       today's editions, refreshes, prompts, stats (reads only)
 *   POST   /api/feed/edition/open          today's free edition, built once per Feed day
 *   POST   /api/feed/refresh               one refresh: ~10 new cards, 429 at 0
 *   POST   /api/feed/prompt {text, save}   one refresh spent on a prompt (web search), 429 at 0
 *   POST   /api/feed/cards/:id/signal      {kind, value?}: a rating or quiet signal
 *   POST   /api/feed/signals               {signals:[{cardId, kind, value?}]}: quiet signals in a batch
 *   GET    /api/feed/cards/:id/reader      a read's article for the reader view
 *   POST   /api/feed/cards/:id/answer      {choice, zoom?} or {value}: a game's answer; the first counts
 *   GET    /api/feed/cards/:id/picture     a deck card's picture, fetched by the bridge
 *   PUT    /api/feed/place {cardId}        the card he stopped at, for every device
 *   GET    /api/feed/kept?q=               the facts he liked
 *   GET    /api/feed/profile  PUT {text}   the taste profile
 *   GET    /api/feed/settings PUT {enabled?, refreshesPerDay?, mix?}
 *   GET    /api/feed/prompts  POST {text}  DELETE /api/feed/prompts/:id
 *   GET    /api/feed/status                {enabled}: whether the rail offers the Feed
 */
import { FeedError } from './service.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }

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

const decode = (v) => { try { return decodeURIComponent(v) } catch { throw new FeedError('INVALID_PATH', 'Malformed identifier.') } }

export function createFeedHttpHandler({ service, authMethod = (_req) => 'unknown', maxBodyBytes = 64_000 }: { service: any; authMethod?: (req: any) => string; maxBodyBytes?: number }) {
  if (!service) throw new TypeError('createFeedHttpHandler requires service')
  return async function feedHttpHandler(req, res, url: URL = new URL(req.url, 'http://localhost')) {
    const path = url.pathname.replace(/\/+$/, '') || '/'
    if (path !== '/api/feed' && !path.startsWith('/api/feed/')) return false
    const ctx = { actor: 'owner', auth: authMethod(req) || 'unknown' }
    const m = req.method
    try {
      if (path === '/api/feed' && m === 'GET') return send(res, 200, service.state()), true
      if (path === '/api/feed/status' && m === 'GET') return send(res, 200, { enabled: service.settings().enabled }), true
      if (path === '/api/feed/edition/open' && m === 'POST') return send(res, 200, await service.openEdition(ctx)), true
      if (path === '/api/feed/refresh' && m === 'POST') return send(res, 200, await service.refresh({}, ctx)), true
      if (path === '/api/feed/prompt' && m === 'POST') {
        const body = await readJson(req, maxBodyBytes)
        return send(res, 200, await service.refresh({ prompt: String(body.text ?? ''), save: body.save === true }, ctx)), true
      }
      if (path === '/api/feed/signals' && m === 'POST') {
        const body = await readJson(req, maxBodyBytes)
        return send(res, 200, service.signals(body.signals, ctx)), true
      }
      const card = /^\/api\/feed\/cards\/([^/]+)\/(signal|reader|cover|answer|picture)$/.exec(path)
      if (card && card[2] === 'signal' && m === 'POST') {
        const body = await readJson(req, maxBodyBytes)
        return send(res, 200, service.signal(decode(card[1]), String(body.kind ?? ''), body.value ?? null, ctx)), true
      }
      if (card && card[2] === 'answer' && m === 'POST') return send(res, 200, service.answer(decode(card[1]), await readJson(req, maxBodyBytes), ctx)), true
      if (path === '/api/feed/place' && m === 'PUT') return send(res, 200, service.setPlace((await readJson(req, maxBodyBytes))?.cardId)), true
      if (path === '/api/feed/kept' && m === 'GET') return send(res, 200, service.kept(url.searchParams.get('q') || '')), true
      if (card && (card[2] === 'cover' || card[2] === 'picture') && m === 'GET') {
        const { bytes, ext } = await service[card[2]](decode(card[1]))
        res.writeHead(200, {
          'content-type': 'image/' + (ext === 'jpg' ? 'jpeg' : ext),
          'content-length': bytes.length,
          'content-security-policy': "default-src 'none'; sandbox",
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
        })
        res.end(bytes)
        return true
      }
      if (card && card[2] === 'reader' && m === 'GET') return send(res, 200, await service.reader(decode(card[1]))), true
      if (path === '/api/feed/profile') {
        if (m === 'GET') return send(res, 200, service.profile()), true
        if (m === 'PUT') return send(res, 200, service.setProfile((await readJson(req, maxBodyBytes)).text, ctx)), true
      }
      if (path === '/api/feed/settings') {
        if (m === 'GET') return send(res, 200, service.settings()), true
        if (m === 'PUT') return send(res, 200, service.updateSettings(await readJson(req, maxBodyBytes), ctx)), true
      }
      if (path === '/api/feed/prompts') {
        if (m === 'GET') return send(res, 200, { prompts: service.listPrompts() }), true
        if (m === 'POST') return send(res, 200, { prompts: service.addPrompt((await readJson(req, maxBodyBytes)).text, ctx) }), true
      }
      const prompt = /^\/api\/feed\/prompts\/([^/]+)$/.exec(path)
      if (prompt && m === 'DELETE') return send(res, 200, { prompts: service.removePrompt(decode(prompt[1]), ctx) }), true
      send(res, 404, { error: { code: 'NOT_FOUND', message: 'No such Feed route.' } })
      return true
    } catch (error) {
      if (error instanceof FeedError) {
        send(res, error.status, { error: { code: error.code, message: error.message } })
        return true
      }
      throw error
    }
  }
}
