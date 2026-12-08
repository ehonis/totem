// home/alarms/http.ts — `/api/home/alarms`, behind the /api/* auth gate.
//
//   GET    /api/home/alarms                         { alarms, nextAlarm, sync, backup }
//   POST   /api/home/alarms                         a new alarm (the spec)
//   GET    /api/home/alarms/:id                     one alarm
//   PUT    /api/home/alarms/:id                     edit (fields not given keep their value)
//   DELETE /api/home/alarms/:id
//   POST   /api/home/alarms/:id/snooze              sent to HA's ring script; stops a backup ring
//   POST   /api/home/alarms/:id/dismiss
//   POST   /api/home/alarms/:id/skip-next           { skip: true | false }
//   POST   /api/home/alarms/test-backup             ring the backup on the satellite for a few
//                                                   seconds; in APPROVAL_ROUTES (a session or the code)
//
// Answers 404 while Home Assistant is not set up. Not in ETAG_PATHS: live state.
// The tone the backup ringer plays is served before the gate, by alarms/tone.ts.
import { readJson } from '../../dev/http.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }
const ONE = /^\/api\/home\/alarms\/([a-z0-9_]{1,40})(?:\/(snooze|dismiss|skip-next))?$/

export function createAlarmHttpHandler({ engine, configured, context = () => ({ channel: 'web' }), log = () => {} }: { engine: any; configured: () => boolean; context?: (req: any) => Record<string, any>; log?: (...args: any[]) => void }) {
  return async function alarmHttpHandler(req, res, _url, path) {
    if (path !== '/api/home/alarms' && !path.startsWith('/api/home/alarms/')) return false
    if (!configured()) { send(res, 404, { error: 'Home Assistant is not set up' }); return true }
    const attempt = async (fn) => {
      try {
        send(res, 200, await fn())
      } catch (e) {
        const status = Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 ? e.status : 500
        if (status === 500) log('home alarm route failed', path, e?.message || e)
        send(res, status, { error: status === 500 ? 'internal error' : (e?.message || 'failed'), ...(e?.code ? { code: e.code } : {}) })
      }
      return true
    }
    const body = async () => {
      const { body: parsed, invalid, tooLarge } = await readJson(req, 32 * 1024)
      if (invalid || tooLarge || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw Object.assign(new Error('body must be a JSON object'), { status: 400 })
      }
      return parsed
    }

    if (path === '/api/home/alarms') {
      if (req.method === 'GET') return attempt(async () => engine.list())
      if (req.method === 'POST') {
        return attempt(async () => {
          const spec = await body()
          // A create never edits: an id that is taken is refused.
          if (typeof spec.id === 'string' && engine.list().alarms.some((a) => a.id === spec.id)) {
            throw Object.assign(new Error(`an alarm ${spec.id} already exists; PUT /api/home/alarms/${spec.id} edits it`), { status: 409, code: 'exists' })
          }
          return engine.set(spec, context(req))
        })
      }
    }
    if (path === '/api/home/alarms/test-backup' && req.method === 'POST') return attempt(() => engine.testBackup(context(req)))
    const m = ONE.exec(path)
    if (m) {
      const [, id, action] = m
      if (!action && req.method === 'GET') return attempt(async () => ({ alarm: engine.get(id) }))
      if (!action && req.method === 'PUT') {
        return attempt(async () => {
          engine.get(id) // 404 for an unknown id: PUT edits, POST creates
          return engine.set({ ...(await body()), id }, context(req))
        })
      }
      if (!action && req.method === 'DELETE') return attempt(() => engine.remove(id, context(req)))
      if (action === 'snooze' && req.method === 'POST') return attempt(() => engine.snooze(id, context(req)))
      if (action === 'dismiss' && req.method === 'POST') return attempt(() => engine.dismiss(id, context(req)))
      if (action === 'skip-next' && req.method === 'POST') {
        return attempt(async () => {
          const { skip = true } = await body().catch(() => ({}))
          if (typeof skip !== 'boolean') throw Object.assign(new Error('skip must be true or false'), { status: 400 })
          return engine.skipNext(id, { skip }, context(req))
        })
      }
    }
    send(res, 404, { error: 'not found' })
    return true
  }
}
