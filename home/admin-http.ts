// home/admin-http.ts — `/api/home/admin/*`, the owner's Home Assistant admin
// (home/admin.ts, docs/home.md § Admin). Behind the /api/* auth gate; every
// write is an approval route (auth/approval-routes.ts: a signed-in session or
// the approval code, never the bearer alone), and this handler refuses a write
// the table does not gate, so a route added here and forgotten there fails shut.
//
//   GET  /api/home/admin/registry                  { areas, devices, entities }
//   GET  /api/home/admin/zigbee                    { available, until, joined }
//   POST /api/home/admin/zigbee/permit             { duration }  (0 closes)
//   GET  /api/home/admin/integrations              { available, configured, discovered }
//   POST /api/home/admin/flows                     { handler }     → { step, strings, integration }
//   GET  /api/home/admin/flows/:id                                  → the step now (after `external`, `progress`;
//                                                                     an approval route: HA's GET runs the step again)
//   POST /api/home/admin/flows/:id                 { input }       → the next step
//   POST /api/home/admin/flows/:id/abort
//   POST /api/home/admin/areas                     { name }
//   POST /api/home/admin/areas/:id                 { name }
//   POST /api/home/admin/areas/:id/delete          (only when empty)
//   POST /api/home/admin/devices/:id               { name?, areaId? }
//   POST /api/home/admin/entities/:id              { name?, areaId? }
//   GET  /api/home/admin/voice                     pipelines and their choices
//   GET  /api/home/admin/voice/voices?engine=&language=
//   POST /api/home/admin/voice/:id                 { ttsVoice?, sttEngine?, … } (a pipeline)
//   GET  /api/home/admin/system                    versions, updates, backups
//   POST /api/home/admin/backup
import { readJson } from '../dev/http.ts'
import { approvalRouteFor } from '../auth/approval-routes.ts'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }
const PREFIX = '/api/home/admin'
const SEG = '([^/]{1,255})'

export function createHomeAdminHttpHandler({ admin, configured, context = () => ({ channel: 'web' }), log = () => {} }: { admin: any; configured: () => boolean; context?: (req: any) => Record<string, any>; log?: (...args: any[]) => void }) {
  const routes: [string, RegExp, (req: any, ids: string[], url: URL) => any][] = [
    ['GET', /^\/registry$/, () => admin.registry()],
    ['GET', /^\/zigbee$/, () => admin.zigbee()],
    ['POST', /^\/zigbee\/permit$/, async (req) => admin.permitJoin(await body(req), context(req))],
    ['GET', /^\/integrations$/, () => admin.integrations()],
    ['POST', /^\/flows$/, async (req) => admin.startFlow(await body(req), context(req))],
    ['GET', new RegExp(`^/flows/${SEG}$`), (req, [id]) => admin.getFlow(id)],
    ['POST', new RegExp(`^/flows/${SEG}/abort$`), (req, [id]) => admin.abortFlow(id, context(req))],
    ['POST', new RegExp(`^/flows/${SEG}$`), async (req, [id]) => admin.stepFlow(id, await body(req), context(req))],
    ['POST', /^\/areas$/, async (req) => admin.createArea(await body(req), context(req))],
    ['POST', new RegExp(`^/areas/${SEG}/delete$`), (req, [id]) => admin.deleteArea(id, context(req))],
    ['POST', new RegExp(`^/areas/${SEG}$`), async (req, [id]) => admin.renameArea(id, await body(req), context(req))],
    ['POST', new RegExp(`^/devices/${SEG}$`), async (req, [id]) => admin.updateDevice(id, await body(req), context(req))],
    ['POST', new RegExp(`^/entities/${SEG}$`), async (req, [id]) => admin.updateEntity(id, await body(req), context(req))],
    ['GET', /^\/voice$/, () => admin.voice()],
    ['GET', /^\/voice\/voices$/, (req, _m, url) => admin.voices({ engine: url.searchParams.get('engine'), language: url.searchParams.get('language') })],
    ['POST', new RegExp(`^/voice/${SEG}$`), async (req, [id]) => admin.updatePipeline(id, await body(req), context(req))],
    ['GET', /^\/system$/, () => admin.system()],
    ['POST', /^\/backup$/, (req) => admin.backupNow(context(req))],
  ]

  async function body(req) {
    const { body: parsed, invalid, tooLarge } = await readJson(req, 64 * 1024)
    if (invalid || tooLarge || (parsed !== undefined && parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed)))) {
      throw Object.assign(new Error('body must be a JSON object'), { status: 400 })
    }
    return parsed || {}
  }

  return async function homeAdminHttpHandler(req, res, url, path) {
    if (path !== PREFIX && !path.startsWith(`${PREFIX}/`)) return false
    if (!configured()) {
      send(res, 404, { error: { message: 'Home Assistant is not set up', code: 'not_configured' } })
      return true
    }
    // Fail shut: a write here is only ever reached through the approval gate.
    if (req.method !== 'GET' && !approvalRouteFor(req.method, path)) {
      send(res, 403, { error: { message: 'not an approval route', code: 'APPROVAL_ROUTE_MISSING' } })
      return true
    }
    const rest = path.slice(PREFIX.length)
    for (const [method, pattern, run] of routes) {
      if (req.method !== method) continue
      const m = pattern.exec(rest)
      if (!m) continue
      let ids
      try { ids = m.slice(1).map(decodeURIComponent) } catch { send(res, 400, { error: { message: 'bad id', code: 'bad_request' } }); return true }
      try {
        send(res, 200, await run(req, ids, url))
      } catch (e) {
        const status = Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 ? e.status : 500
        if (status === 500) log('home admin route failed', path, e?.message || e)
        // { error: { message, code } }, as the clients' api() reads a refusal (a code such as
        // confirm_fallback or not_empty is what the screens act on).
        send(res, status, { error: { message: status === 500 ? 'internal error' : (e?.message || 'failed'), code: e?.code || null, ...(status !== 500 && e?.details ? { details: e.details } : {}) } })
      }
      return true
    }
    send(res, 404, { error: { message: 'not found', code: 'not_found' } })
    return true
  }
}
