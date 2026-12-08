// home/voice/http.ts — POST /api/home/converse, Home Assistant's conversation agent.
//
// Matched before the auth gate, like /api/fleet/report: HA's custom integration
// (totem_conversation) holds its own token, HOME_VOICE_TOKEN, never the bridge
// secret. 404 while that token is unset, so the route does not exist until the
// owner sets it up. The token is compared in constant time (hashes of both, so
// even the length does not leak) and never appears in a response or log line.
//
// Failed tokens are counted per client (the socket's address): after
// MAX_FAILURES inside FAILURE_WINDOW_MS the client gets 429s, correct token or
// not, until the oldest failure ages out, so the token cannot be guessed.
//
//   request  { text, conversationId, language, deviceId, satelliteId }
//   response { speech, continueConversation }
import { createHash, timingSafeEqual } from 'node:crypto'
import { readJson } from '../../dev/http.ts'

export const HOME_CONVERSE_PATH = '/api/home/converse'
export const MAX_FAILURES = 10
export const FAILURE_WINDOW_MS = 15 * 60_000
const MAX_TRACKED_CLIENTS = 1000
const MAX_TEXT = 2000

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }

/** Constant-time comparison of a presented token with the expected one. */
export function sameToken(given, expected) {
  const a = createHash('sha256').update(String(given)).digest()
  const b = createHash('sha256').update(String(expected)).digest()
  return timingSafeEqual(a, b)
}

const shortString = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null)

export function createVoiceHttpHandler({ token, converse, now = () => Date.now(), log = () => {}, clientKey = (req) => req.socket?.remoteAddress || 'unknown' }: { token: () => string | undefined; converse: (input: any) => Promise<any>; now?: () => number; log?: (...args: any[]) => void; clientKey?: (req: any) => string }) {
  const failures = new Map() // client -> [at, …], in recency order

  function recent(key, at) {
    const list = (failures.get(key) || []).filter((t) => at - t < FAILURE_WINDOW_MS)
    if (list.length) failures.set(key, list)
    else failures.delete(key)
    return list
  }

  function fail(key, at) {
    const list = [...recent(key, at), at]
    failures.delete(key)
    failures.set(key, list)
    while (failures.size > MAX_TRACKED_CLIENTS) failures.delete(failures.keys().next().value)
  }

  return async function voiceHttpHandler(req, res) {
    const expected = String(token() || '').trim()
    if (!expected) { send(res, 404, { error: 'not found' }); return true }
    if (req.method !== 'POST') { send(res, 405, { error: 'POST only' }); return true }
    const key = clientKey(req)
    const at = now()
    if (recent(key, at).length >= MAX_FAILURES) {
      res.setHeader('retry-after', String(Math.ceil(FAILURE_WINDOW_MS / 1000)))
      send(res, 429, { error: 'too many failed attempts' })
      return true
    }
    const given = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''))?.[1]?.trim() || ''
    if (!given || !sameToken(given, expected)) {
      fail(key, at)
      log('home voice: refused a request with a wrong or missing token')
      send(res, 401, { error: 'unauthorized' })
      return true
    }
    const { body, invalid, tooLarge } = await readJson(req, 16 * 1024)
    if (tooLarge) {
      // The rest of the body was never read: close the socket, or a client that reuses it
      // has its next request read as the leftovers (a reset).
      res.setHeader('connection', 'close')
      send(res, 413, { error: 'body over 16 KB' })
      return true
    }
    if (invalid || !body || typeof body !== 'object' || Array.isArray(body)) { send(res, 400, { error: 'body must be a JSON object' }); return true }
    const text = shortString(body.text, MAX_TEXT)?.trim()
    if (!text) { send(res, 400, { error: 'text is required' }); return true }
    const answer = await converse({
      text,
      conversationId: shortString(body.conversationId, 200),
      language: shortString(body.language, 20) || 'en',
      deviceId: shortString(body.deviceId, 200),
      satelliteId: shortString(body.satelliteId, 200),
    })
    send(res, 200, { speech: answer.speech, continueConversation: answer.continueConversation === true })
    return true
  }
}
