/**
 * Settings → Feed › Sources: the `/api/feed/sources*` adapter, mounted in bridge.ts
 * ahead of the Feed's own handler, behind the dashboard's auth check. Thin: the
 * rules are in feed/sources/config.ts, which also writes the audit line.
 *
 *   GET  /api/feed/sources                  each source's switch and settings, the news
 *                                           decision, the YouTube accounts, whether
 *                                           Gmail is connected, X's sign-in, last reads
 *   PUT  /api/feed/sources                  {youtube?, rss?, trending?, newsletters?, x?,
 *                                           editionPush?, newsToFeed?}
 *   POST /api/feed/sources/youtube/auth     {label}: the Google sign-in URL (read-only YouTube scope)
 *   POST /api/feed/sources/youtube/remove   {label}
 *   POST /api/feed/sources/x/sign-out       forget X's cookies
 *
 * X is signed in from a chat (the browser hand-off, totem_x_sign_in), never here.
 * None of these confers an approval: the Drive and Gmail account routes they
 * mirror are not approval routes either.
 */
import { SOURCE_IDS, SourcesConfigError } from './config.ts'
import type { SourcesConfigStore } from './config.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }

async function readJson(req, maxBytes: number) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > maxBytes) throw Object.assign(new Error(`Request body exceeds ${maxBytes} bytes.`), { status: 413, code: 'BODY_TOO_LARGE' })
    chunks.push(chunk)
  }
  if (!bytes) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400, code: 'INVALID_JSON' }) }
}

export interface SourcesHttpDeps {
  config: SourcesConfigStore
  feedOn: () => boolean
  runs: (ids: string[]) => Record<string, unknown>
  youtube?: { configured: () => boolean; listAccounts: () => Promise<any>; startAuth: (b: any) => any; removeAccount: (b: any) => Promise<any> } | null
  gmailAccounts?: () => string[]
  xReader?: { status: () => Promise<any>; signOut: () => Promise<any> } | null
  authMethod?: (req: any) => string
  maxBodyBytes?: number
}

export function createFeedSourcesHttpHandler({ config, feedOn, runs, youtube = null, gmailAccounts = () => [], xReader = null, authMethod = () => 'unknown', maxBodyBytes = 32_000 }: SourcesHttpDeps) {
  if (!config) throw new TypeError('createFeedSourcesHttpHandler requires config')

  // Listing YouTube accounts asks Google (/channels): a GET of the page does, a
  // change to another source reuses the last answer for a few minutes.
  let ytCache: { at: number; accounts: any[] } | null = null
  async function ytAccounts(fresh: boolean) {
    if (!youtube?.configured()) return []
    if (!fresh && ytCache && Date.now() - ytCache.at < 10 * 60_000) return ytCache.accounts
    const accounts = await youtube.listAccounts().then((r: any) => (Array.isArray(r) ? r : r?.accounts || []), () => [])
    ytCache = { at: Date.now(), accounts }
    return accounts
  }

  async function view({ fresh = true } = {}) {
    const on = feedOn()
    const [ytList, x] = await Promise.all([
      ytAccounts(fresh),
      xReader ? xReader.status().catch((e) => ({ connected: false, state: 'error', nextStep: String(e?.message || e).slice(0, 200) })) : Promise.resolve(null),
    ])
    const decision = config.newsDecision()
    return {
      sources: config.get(),
      news: { toFeed: config.newsToFeed(on), on: decision?.on === true, feedOn: on },
      youtube: { configured: Boolean(youtube?.configured()), accounts: ytList.map((a) => ({ label: a.label, channel: a.channel || '', status: a.status, error: a.error || '' })) },
      gmail: { connected: gmailAccounts().length > 0 },
      x: x && { connected: Boolean(x.connected), state: x.state, nextStep: x.nextStep || null, signedInAt: x.signedInAt || null, signedOutAt: x.signedOutAt || null, pagesLastHour: x.pagesLastHour ?? 0, pageLimit: x.pageLimit ?? null },
      runs: runs([...SOURCE_IDS]),
    }
  }

  return async function feedSourcesHttpHandler(req, res, url: URL = new URL(req.url, 'http://localhost')) {
    const path = url.pathname.replace(/\/+$/, '') || '/'
    if (path !== '/api/feed/sources' && !path.startsWith('/api/feed/sources/')) return false
    const m = req.method
    const ctx = { actor: 'owner', auth: authMethod(req) || 'unknown' }
    try {
      if (path === '/api/feed/sources') {
        if (m === 'GET') return send(res, 200, await view()), true
        if (m === 'PUT') {
          config.update(await readJson(req, maxBodyBytes), ctx)
          return send(res, 200, await view({ fresh: false })), true
        }
      }
      if (path === '/api/feed/sources/youtube/auth' && m === 'POST') {
        if (!youtube?.configured()) return send(res, 409, { error: { code: 'NOT_CONFIGURED', message: 'Google sign-in is not set up on this Totem (Settings → Connections).' } }), true
        return send(res, 200, youtube.startAuth(await readJson(req, maxBodyBytes))), true
      }
      if (path === '/api/feed/sources/youtube/remove' && m === 'POST' && youtube) {
        ytCache = null
        return send(res, 200, await youtube.removeAccount(await readJson(req, maxBodyBytes))), true
      }
      if (path === '/api/feed/sources/x/sign-out' && m === 'POST' && xReader) {
        await xReader.signOut()
        return send(res, 200, await view()), true
      }
      send(res, 404, { error: { code: 'NOT_FOUND', message: 'No such Feed sources route.' } })
      return true
    } catch (e) {
      const status = e instanceof SourcesConfigError ? 400 : (e?.status && e.status < 600 ? e.status : 500)
      send(res, status, { error: { code: e?.code || (status === 500 ? 'INTERNAL' : 'BAD_REQUEST'), message: status === 500 ? 'Could not change the Feed sources.' : String(e?.message || e) } })
      return true
    }
  }
}
