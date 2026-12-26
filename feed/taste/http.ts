/**
 * Taste training's routes (docs/feed.md → Taste training), mounted in bridge.ts
 * ahead of the Feed's own adapter and behind the same API gate. Thin: the rules
 * are in feed/taste/service.ts, which writes the audit line.
 *
 *   POST /api/feed/cards/:id/taste       {kind: verdict|pick|note|region, value}
 *   GET  /api/feed/taste/images/:name    a taste card's picture (kept under data/feed-taste/images)
 *   GET  /api/feed/taste/settings        {enabled}
 *   PUT  /api/feed/taste/settings        {enabled}
 *
 * None of these is an approval route: a rating and the switch stay in the Feed's
 * own store. What a rating may lead to, a proposed skill edit, is only staged in
 * the inbox, whose accept is the approval route.
 */
import { createReadStream, statSync } from 'node:fs'

import { TasteError } from './service.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }

async function readJson(req, maxBytes) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > maxBytes) throw new TasteError('BODY_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413)
    chunks.push(chunk)
  }
  if (!bytes) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new TasteError('INVALID_JSON', 'Request body must be valid JSON.') }
}

export function createTasteHttpHandler({ taste, feedOn = () => true, authMethod = (_req) => 'unknown', maxBodyBytes = 16_000 }: { taste: any; feedOn?: () => boolean; authMethod?: (req: any) => string; maxBodyBytes?: number }) {
  if (!taste) throw new TypeError('createTasteHttpHandler requires taste')
  return async function tasteHttpHandler(req, res, url: URL = new URL(req.url, 'http://localhost')) {
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const card = /^\/api\/feed\/cards\/([^/]+)\/taste$/.exec(path)
    if (!card && !path.startsWith('/api/feed/taste/')) return false
    const ctx = { actor: 'owner', auth: authMethod(req) || 'unknown' }
    try {
      if (card && req.method === 'POST') {
        if (!feedOn()) throw new TasteError('FEED_OFF', 'The Feed is off. Turn it on in Settings → Feed.', 409)
        let id
        try { id = decodeURIComponent(card[1]) } catch { throw new TasteError('INVALID_PATH', 'Malformed identifier.') }
        const body = await readJson(req, maxBodyBytes)
        return send(res, 200, taste.rate(id, body.kind, body.value ?? null, ctx)), true
      }
      if (path === '/api/feed/taste/settings') {
        if (req.method === 'GET') return send(res, 200, taste.settings()), true
        if (req.method === 'PUT') return send(res, 200, taste.setEnabled((await readJson(req, maxBodyBytes)).enabled, ctx)), true
      }
      const image = /^\/api\/feed\/taste\/images\/([^/]+)$/.exec(path)
      if (image && req.method === 'GET') {
        if (!feedOn()) throw new TasteError('FEED_OFF', 'The Feed is off. Turn it on in Settings → Feed.', 409)
        const file = taste.imagePath(image[1])
        // Gone between the check and the read (a sweep, a disk error): a 404, never a crash.
        let size: number
        try { const st = file ? statSync(file) : null; size = st?.isFile() ? st.size : -1 } catch { size = -1 }
        if (!file || size < 0) throw new TasteError('NOT_FOUND', 'No such picture.', 404)
        const ext = image[1].split('.').pop()
        const stream = createReadStream(file)
        stream.on('error', () => {
          if (!res.headersSent) send(res, 404, { error: { code: 'NOT_FOUND', message: 'No such picture.' } })
          else res.destroy()
        })
        stream.once('open', () => {
          res.writeHead(200, {
            'content-type': IMAGE_TYPES[ext] || 'application/octet-stream',
            'content-length': size,
            'cache-control': 'private, max-age=604800, immutable',
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; sandbox",
          })
          stream.pipe(res)
        })
        return true
      }
      send(res, 404, { error: { code: 'NOT_FOUND', message: 'No such taste route.' } })
      return true
    } catch (error) {
      if (error instanceof TasteError) {
        send(res, error.status, { error: { code: error.code, message: error.message } })
        return true
      }
      throw error
    }
  }
}
