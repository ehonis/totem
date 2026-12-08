// The dashboard's routes for the owner's other computers (docs/agent-hosts.md).
//
//   GET    /api/hosts               the computers, live status and what each can run
//   POST   /api/hosts/pairings      a one-time pairing code (APPROVAL_ROUTES: high)
//   PATCH  /api/hosts/:id           rename
//   DELETE /api/hosts/:id           forget it (its runner hears 4401 and stops)
//   POST   /api/hosts/:id/refresh   ask the runner to look at its CLIs again
//   GET    /api/hosts/runner.mjs    the runner script, for a computer without the desktop app
//                                   (runner/totem-runner.ts with its types stripped, runner/build.ts)
//
// And, before the sign-in gate (the runner has no session), only:
//   POST   /api/hosts/claim         swap a pairing code for the runner's token

import { readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { cleanName, HOST_DRIVERS, PAIR_CODE_TTL_MS } from './store.ts'
import type { HostStore } from './store.ts'
import type { HostHub } from './hub.ts'
import { stripTypes } from '../runner/build.ts'

export const HOSTS_CLAIM_PATH = '/api/hosts/claim'

/** One computer as the dashboard draws it. */
export function hostView(host, status) {
  const seen = status?.online ? status.hello : host.seen
  const clis = {}
  for (const d of HOST_DRIVERS) clis[d] = seen?.clis?.[d] || { state: 'unknown', detail: '', version: '' }
  return {
    id: host.id,
    name: host.name,
    platform: seen?.platform && seen.platform !== 'unknown' ? seen.platform : host.platform,
    online: !!status?.online,
    connectedAt: status?.connectedAt || 0,
    lastSeenAt: host.lastSeenAt || 0,
    createdAt: host.createdAt,
    running: status?.running || 0,
    maxAccess: seen?.maxAccess || 'supervised',
    runnerVersion: seen?.runnerVersion || '',
    hostname: seen?.hostname || '',
    clis,
  }
}

// `connectUrl`: the address a runner should use, when the owner set one
// (HOSTS_CONNECT_URL): the dashboard may be behind a sign-in page a runner cannot pass.
export function createHostsHttp({ store, hub, readJsonBody, send, log = () => {}, runnerFile, serverName = () => hostname(), connectUrl = () => '' }: {
  store?: HostStore
  hub?: HostHub
  readJsonBody?: (req: any) => Promise<any>
  send?: (res: any, status: number, body: any, ...rest: any[]) => unknown
  log?: (...args: any[]) => void
  runnerFile?: string
  serverName?: () => string
  connectUrl?: () => string
} = {}) {
  const list = async () => (await store.list()).map((h) => hostView(h, hub.status(h.id)))

  async function handle(req, res, url, path) {
    if (path === '/api/hosts' && req.method === 'GET') {
      return send(res, 200, { server: { name: serverName() }, hosts: await list(), pairCodeTtlMs: PAIR_CODE_TTL_MS, connectUrl: connectUrl() }), true
    }
    if (path === '/api/hosts/pairings' && req.method === 'POST') {
      try {
        const { code, expiresAt } = await store.createPairing()
        return send(res, 200, { code, expiresAt }), true
      } catch (e) {
        return send(res, e.status || 500, { error: { code: e.code || 'ERROR', message: e.status ? e.message : 'internal error' } }), true
      }
    }
    if (path === '/api/hosts/runner.mjs' && req.method === 'GET') {
      let body
      try { body = Buffer.from(stripTypes(await readFile(runnerFile, 'utf8'))) } catch { return send(res, 404, { error: 'not found' }), true }
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'content-disposition': 'attachment; filename="totem-runner.mjs"',
        'cache-control': 'no-store',
        'content-length': body.length,
      })
      res.end(body)
      return true
    }
    const one = /^\/api\/hosts\/([a-z0-9][a-z0-9-]{0,63})(\/refresh)?$/.exec(path)
    if (!one) return false
    const [, id, refresh] = one
    const host = await store.get(id)
    if (!host) return send(res, 404, { error: { code: 'HOST_NOT_FOUND', message: 'That computer is not paired.' } }), true
    if (refresh && req.method === 'POST') {
      const conn = hub.conn(id)
      if (!conn) return send(res, 409, { error: { code: 'HOST_OFFLINE', message: `${host.name} is offline.` } }), true
      try { await conn.request('probe', {}, { timeoutMs: 60_000 }) } catch (e) {
        return send(res, 504, { error: { code: 'HOST_TIMEOUT', message: e.message } }), true
      }
      return send(res, 200, { host: hostView(await store.get(id), hub.status(id)) }), true
    }
    if (!refresh && req.method === 'PATCH') {
      const body = await readJsonBody(req)
      if (typeof body?.name !== 'string' || !body.name.trim()) return send(res, 400, { error: { code: 'BAD_NAME', message: 'A name is needed.' } }), true
      const next = await store.rename(id, cleanName(body.name))
      return send(res, 200, { host: hostView(next, hub.status(id)) }), true
    }
    if (!refresh && req.method === 'DELETE') {
      await store.remove(id)
      hub.drop(id)
      log(`hosts: removed ${host.name}`)
      return send(res, 200, { ok: true }), true
    }
    return false
  }

  /** The claim, before the sign-in gate. `caller` is the socket address, for the wrong-code limit. */
  async function claim(req, res, caller) {
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' })
    let body
    try { body = await readJsonBody(req) } catch { return send(res, 400, { error: { code: 'BAD_BODY', message: 'Send JSON.' } }) }
    try {
      const r = await store.claim({ code: body?.code, name: body?.name, platform: body?.platform, caller })
      log(`hosts: paired ${r.name}`)
      return send(res, 200, r)
    } catch (e) {
      return send(res, e.status || 500, { error: { code: e.code || 'ERROR', message: e.status ? e.message : 'internal error' } })
    }
  }

  return { handle, claim, list }
}
