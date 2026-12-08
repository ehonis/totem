// home/http.ts — the `/api/home` adapter, behind the /api/* auth gate.
//
//   GET    /api/home/status                          { configured, connected, haVersion, error }
//   GET    /api/home/snapshot                        the snapshot (web/src/home/types.ts)
//   GET    /api/home/events                          SSE: `snapshot` once, then `entity`, `health`
//   POST   /api/home/call                            { domain, service, target, data } (allowlist)
//   GET    /api/home/music/search?q=                 { query, playlists: [{ name, uri }] } (a fixed read)
//   GET    /api/home/automations                     { automations }
//   GET    /api/home/automations/:id                 { id, config }
//   PUT    /api/home/automations/:id                 { config }  (`new` as the id creates one)
//   DELETE /api/home/automations/:id                 an approval route: a session or the code
//   POST   /api/home/automations/:id/(trigger|enable|disable)
//
// Everything but status answers 404 while HA_URL or HA_TOKEN is unset. None of
// this is in ETAG_PATHS: it is live state. Errors are scrubbed by the client
// before they get here; the 500 path says nothing of its own.
import { readJson } from '../dev/http.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }
const HEARTBEAT_MS = 15_000

/**
 * `context(req)`: who is writing, for the audit ({ actor, channel, auth }); the
 * service records each write once it is done.
 */
export function createHomeHttpHandler({ service, configured, context = () => ({ channel: 'web' }), log = () => {}, heartbeatMs = HEARTBEAT_MS }: { service: any; configured: () => boolean; context?: (req: any) => Record<string, any>; log?: (...args: any[]) => void; heartbeatMs?: number }) {
  function events(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const write = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }
    // Events that happen while the first snapshot is read are held, then sent after it.
    let held = []
    const off = service.onEvent((ev) => {
      const payload = ev.type === 'snapshot' ? ev.snapshot : ev.type === 'health' ? ev.health : (({ type, ...rest }) => rest)(ev)
      if (held) held.push([ev.type, payload])
      else write(ev.type, payload)
    })
    const beat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n') }, heartbeatMs)
    beat.unref?.()
    let closed = false
    const close = () => { if (closed) return; closed = true; clearInterval(beat); off() }
    req.on('close', close)
    res.on('close', close)
    service.snapshot().then((snap) => {
      write('snapshot', snap)
      const queued = held
      held = null
      for (const [event, payload] of queued) if (event !== 'snapshot') write(event, payload)
    }, (e) => {
      // Not connected yet: say so, and let the stream carry the snapshot when it comes.
      const unknown = { ok: false, detail: 'Unknown until Home Assistant answers' }
      write('health', { ha: { ok: false, detail: e?.message || 'Not connected' }, satellite: unknown, speaker: unknown })
      const queued = held
      held = null
      for (const [event, payload] of queued) write(event, payload)
    })
    return true
  }

  const automationRoute = /^\/api\/home\/automations\/([A-Za-z0-9_.-]{1,255})(?:\/(trigger|enable|disable))?$/

  return async function homeHttpHandler(req, res, url, path) {
    if (path !== '/api/home' && !path.startsWith('/api/home/')) return false
    if (req.method === 'GET' && path === '/api/home/status') {
      send(res, 200, service.status())
      return true
    }
    if (!configured()) {
      send(res, 404, { error: 'Home Assistant is not set up' })
      return true
    }
    const attempt = async (fn) => {
      try {
        send(res, 200, await fn())
      } catch (e) {
        const status = Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 ? e.status : 500
        if (status === 500) log('home route failed', path, e?.message || e)
        send(res, status, { error: status === 500 ? 'internal error' : (e?.message || 'failed'), ...(e?.code ? { code: e.code } : {}) })
      }
      return true
    }
    const body = async () => {
      const { body: parsed, invalid, tooLarge } = await readJson(req, 64 * 1024)
      if (invalid || tooLarge || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw Object.assign(new Error('body must be a JSON object'), { status: 400 })
      }
      return parsed
    }

    if (req.method === 'GET' && path === '/api/home/snapshot') return attempt(() => service.snapshot())
    if (req.method === 'GET' && path === '/api/home/events') return events(req, res)
    if (req.method === 'POST' && path === '/api/home/call') {
      return attempt(async () => {
        const { domain, service: name, target, data } = await body()
        return service.callService({ domain, service: name, target, data }, context(req))
      })
    }
    if (req.method === 'GET' && path === '/api/home/music/search') return attempt(() => service.musicSearch(url.searchParams.get('q') ?? ''))
    if (req.method === 'GET' && path === '/api/home/automations') return attempt(async () => ({ automations: await service.listAutomations() }))
    const m = automationRoute.exec(path)
    if (m) {
      const [, id, action] = m
      if (action && req.method === 'POST') return attempt(() => service.runAutomation(id, action, context(req)))
      if (!action && req.method === 'GET') return attempt(() => service.getAutomation(id))
      if (!action && req.method === 'PUT') {
        return attempt(async () => {
          const { config } = await body()
          return service.upsertAutomation({ id: id === 'new' ? null : id, config }, context(req))
        })
      }
      if (!action && req.method === 'DELETE') return attempt(() => service.deleteAutomation(id, context(req)))
    }
    send(res, 404, { error: 'not found' })
    return true
  }
}
