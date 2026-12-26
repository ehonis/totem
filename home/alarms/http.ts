// home/alarms/http.ts — `/api/home/alarms`, behind the /api/* auth gate.
//
//   GET    /api/home/alarms                         { alarms, nextAlarm, sync, backup }; every alarm
//                                                   here and below carries `missed` (missedOnce)
//   POST   /api/home/alarms                         a new alarm (the spec)
//   GET    /api/home/alarms/:id                     one alarm
//   PUT    /api/home/alarms/:id                     edit (fields not given keep their value)
//   DELETE /api/home/alarms/:id
//   POST   /api/home/alarms/:id/snooze              sent to HA's ring script; stops a backup ring
//   POST   /api/home/alarms/:id/dismiss             also for an alarm already deleted that HA still rings
//   POST   /api/home/alarms/dismiss                 stop every ring (the backup, each heard by name, one unnamed)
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

/** The backup's last try (home/alarms/engine.ts MAX_BACKUP_ATTEMPTS). */
const LAST_TRY = 3

/**
 * Whether a one-off is spent without ever ringing, from what the mirror remembers of it
 * (`rings`: store.rings). The engine reports a missed ring for an hour; the clients need
 * it for as long as the alarm is listed, so one is never filed away as rung. Missed is the
 * backup having used its last try on the alarm's day with no ring. An earlier try settles
 * nothing: Home Assistant may still ring late, or its record show that it had. An ordinary
 * ring leaves only `haRangAt`, which counts when it is no older than `armedAt`: an alarm
 * missed, set again for later that day and rung keeps the missed ring's tries. The one ring
 * that does not count is one a Home Assistant restart cut off (`restartRung`), which the
 * backup then owed. Read only.
 */
export function missedOnce(alarm: { date?: string | null; enabled?: boolean }, rings: { armedAt?: number; haRangAt?: number; restartRung?: number; backupTries?: { day: string; n?: number }; backupRang?: string; handled?: string } | null | undefined): boolean {
  const day = alarm.date
  if (!day || alarm.enabled || !rings) return false
  if (rings.backupTries?.day !== day || !(rings.backupTries.n >= LAST_TRY)) return false
  if (rings.backupRang === day || rings.handled === day) return false
  const rangAt = rings.haRangAt || 0
  return !rangAt || rangAt < (rings.armedAt || 0) || rings.restartRung === rangAt
}

export function createAlarmHttpHandler({ engine, configured, rings, context = () => ({ channel: 'web' }), log = () => {} }: { engine: any; configured: () => boolean; rings: (id: string) => any; context?: (req: any) => Record<string, any>; log?: (...args: any[]) => void }) {
  const told = (alarm) => ({ ...alarm, missed: missedOnce(alarm, rings(alarm.id)) })
  const one = async (result) => { const r = await result; return r?.alarm ? { ...r, alarm: told(r.alarm) } : r }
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
      if (req.method === 'GET') return attempt(async () => { const all = engine.list(); return { ...all, alarms: all.alarms.map(told) } })
      if (req.method === 'POST') {
        return attempt(async () => {
          const spec = await body()
          // A create never edits: an id that is taken is refused.
          if (typeof spec.id === 'string' && engine.list().alarms.some((a) => a.id === spec.id)) {
            throw Object.assign(new Error(`an alarm ${spec.id} already exists; PUT /api/home/alarms/${spec.id} edits it`), { status: 409, code: 'exists' })
          }
          return one(engine.set(spec, context(req)))
        })
      }
    }
    if (path === '/api/home/alarms/test-backup' && req.method === 'POST') return attempt(() => engine.testBackup(context(req)))
    if (path === '/api/home/alarms/dismiss' && req.method === 'POST') return attempt(() => engine.dismissAll(context(req)))
    const m = ONE.exec(path)
    if (m) {
      const [, id, action] = m
      if (!action && req.method === 'GET') return attempt(() => one({ alarm: engine.get(id) }))
      if (!action && req.method === 'PUT') {
        return attempt(async () => {
          engine.get(id) // 404 for an unknown id: PUT edits, POST creates
          return one(engine.set({ ...(await body()), id }, context(req)))
        })
      }
      if (!action && req.method === 'DELETE') return attempt(() => engine.remove(id, context(req)))
      if (action === 'snooze' && req.method === 'POST') return attempt(() => engine.snooze(id, context(req)))
      if (action === 'dismiss' && req.method === 'POST') return attempt(() => engine.dismiss(id, context(req)))
      if (action === 'skip-next' && req.method === 'POST') {
        return attempt(async () => {
          const { skip = true } = await body().catch(() => ({}))
          if (typeof skip !== 'boolean') throw Object.assign(new Error('skip must be true or false'), { status: 400 })
          return one(engine.skipNext(id, { skip }, context(req)))
        })
      }
    }
    send(res, 404, { error: 'not found' })
    return true
  }
}
