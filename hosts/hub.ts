// The server's end of the runners' sockets (docs/agent-hosts.md).
//
// A runner connects out to GET /api/hosts/connect (a WebSocket) with its token.
// The upgrade is answered before the dashboard's sign-in gate, on the runner's
// own token, and nothing else is accepted on this path. One live socket per
// computer: a newer one replaces the older (closed with 4409), so a runner that
// reconnects after a network blip is never shut out by its own ghost.
//
// On the socket, all JSON:
//   server → runner  req {id, op, …} (spawn, probe, put_file, list_files,
//                    read_file), stdin, stdin_end, kill, ping, pipe_data,
//                    pipe_close, http_head, http_body, http_end
//   runner → server  hello, res {id, ok, result|error}, out {proc, fd, data},
//                    exit {proc, code}, pong, pipe_open, pipe_data, pipe_close,
//                    http_req, http_abort
//
// Pipes and the HTTP relay carry Totem's tools to the agent the runner started:
// a pipe is an MCP server over stdio (the gateway, run here, one per pipe), the
// relay forwards the run's own tool endpoint (/agent-mcp) to this server's
// loopback port. Both need a token this server handed that runner for a live run.

import { WebSocketServer } from 'ws'
import { randomUUID } from 'node:crypto'
import { RemoteChild } from './remote-child.ts'
import { cleanHello, helloPaths, HOST_ID } from './store.ts'
import type { HostStore } from './store.ts'

export const HOSTS_CONNECT_PATH = '/api/hosts/connect'
export const HOST_PROTOCOL = 1
const PING_MS = 15_000
const SILENT_MS = 45_000
const REQUEST_MS = 30_000
const MAX_FRAME = 8 * 1024 * 1024
const CHUNK = 1024 * 1024

const b64 = (buf) => Buffer.from(buf).toString('base64')
const unb64 = (s) => Buffer.from(String(s || ''), 'base64')

export interface HostHubOptions {
  store?: HostStore
  log?: (...args: any[]) => void
  spawnGateway?: ((options: { runToken: string; cli?: string; [key: string]: any }) => any) | null
  agentMcpUrl?: string
  fetchImpl?: typeof fetch
}

export type HostHub = ReturnType<typeof createHostHub>

/**
 * `spawnGateway({ runToken })`: start the MCP gateway for a pipe a run opened,
 * returning a ChildProcess with stdio pipes (bridge.ts gives it the run's env).
 * `agentMcpUrl`: this server's own /agent-mcp, where relayed requests go.
 */
export function createHostHub({ store, log = () => {}, spawnGateway = null, agentMcpUrl = '', fetchImpl = fetch }: HostHubOptions = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false })
  const conns = new Map() // host id -> Conn
  // Tokens a run may use on its host: run token -> { hostId, kind }.
  const grants = new Map()

  class Conn {
    declare hostId: string
    declare ws: any
    declare hello: any
    declare paths: any
    declare connectedAt: number
    declare lastHeard: number
    declare pending: Map<string, { resolve: (value: any) => void; reject: (error: any) => void; timer: any }>
    declare children: Map<string, RemoteChild>
    declare pipes: Map<string, any>
    declare relays: Map<string, AbortController>
    declare ready: Promise<unknown>
    declare _ready: (value?: unknown) => void
    declare skew: number

    constructor(hostId: string, ws) {
      this.hostId = hostId
      this.ws = ws
      this.hello = null
      this.paths = null
      this.connectedAt = Date.now()
      this.lastHeard = Date.now()
      this.pending = new Map() // request id -> { resolve, reject, timer }
      this.children = new Map() // proc -> RemoteChild
      this.pipes = new Map() // pipe id -> gateway child
      this.relays = new Map() // relay id -> AbortController
      this.ready = new Promise((resolve) => { this._ready = resolve })
    }

    send(frame) {
      if (this.ws.readyState !== this.ws.OPEN) return false
      try { this.ws.send(JSON.stringify(frame)); return true } catch { return false }
    }

    request(op: string, payload = {}, { timeoutMs = REQUEST_MS }: { timeoutMs?: number } = {}): Promise<any> {
      const id = randomUUID()
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.pending.delete(id); reject(Object.assign(new Error(`${this.name()} did not answer in time`), { code: 'HOST_TIMEOUT' })) }, timeoutMs)
        timer.unref?.()
        this.pending.set(id, { resolve, reject, timer })
        if (!this.send({ t: 'req', id, op, ...payload })) {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(Object.assign(new Error(`${this.name()} is not connected`), { code: 'HOST_OFFLINE' }))
        }
      })
    }

    name() { return this.hello?.name || this.hostId }

    /** Start `cli` on the other computer. Returns at once, like spawn(); a refusal arrives as 'error'. */
    // `runToken`: the run's /agent-mcp token, which the gateway a pipe opens names the run
    // by (TOTEM_RUN_TOKEN, as a local gateway does), so proposals and tasks join this chat.
    spawn(cli: string, args: string[], { env = {}, cwd = '', tokens = [], runToken = '' }: { env?: Record<string, string>; cwd?: string; tokens?: string[]; runToken?: string } = {}) {
      const proc = randomUUID()
      const child = new RemoteChild({ proc, send: (f) => this.send(f) })
      this.children.set(proc, child)
      child.once('close', () => this.children.delete(proc))
      for (const t of tokens) grants.set(t, { hostId: this.hostId, conn: this, proc, runToken, cli })
      child.once('close', () => { for (const t of tokens) { if (grants.get(t)?.proc === proc) grants.delete(t) } })
      this.request('spawn', { proc, cli, args, env, cwd, tokens }).catch((e) => child._failed(`${this.name()} could not start ${cli}: ${e.message}`))
      return child
    }

    /** Copy a file from here into the runner's uploads folder; its path there. */
    async putFile(rel, buffer) {
      let path = ''
      if (!buffer.length) return (await this.request('put_file', { rel, offset: 0, data: '', final: true })).path
      for (let offset = 0; offset < buffer.length; offset += CHUNK) {
        const part = buffer.subarray(offset, offset + CHUNK)
        ;({ path } = await this.request('put_file', { rel, offset, data: b64(part), final: offset + part.length >= buffer.length }))
      }
      return path
    }

    async listFiles(opts) { return this.request('list_files', opts) }

    /** A whole file from the runner's readable folders, at most `max` bytes. */
    async readFile(path, { max = 25 * 1024 * 1024 } = {}) {
      const parts = []
      let offset = 0
      for (;;) {
        const r = await this.request('read_file', { path, offset })
        if (r.size > max) throw new Error('file too large')
        const buf = unb64(r.data)
        parts.push(buf)
        offset += buf.length
        if (r.done || !buf.length) break
      }
      return Buffer.concat(parts)
    }

    onFrame(m) {
      this.lastHeard = Date.now()
      switch (m.t) {
        case 'hello': {
          this.hello = { ...cleanHello(m), name: '' }
          this.paths = helloPaths(m)
          // How far that computer's clock is from this one's, for "files made since" (collectOutputs).
          this.skew = Number.isFinite(m.now) ? m.now - Date.now() : 0
          store.seen(this.hostId, m).catch(() => {})
          store.get(this.hostId).then((h) => { if (h && this.hello) this.hello.name = h.name }).catch(() => {})
          this._ready()
          return
        }
        case 'pong': store.touch(this.hostId).catch(() => {}); return
        case 'res': {
          const p = this.pending.get(m.id)
          if (!p) return
          this.pending.delete(m.id)
          clearTimeout(p.timer)
          if (m.ok) {
            // A probe answers with a fresh hello: keep it.
            if (m.result?.t === 'hello') { this.hello = { ...cleanHello(m.result), name: this.hello?.name || '' }; this.paths = helloPaths(m.result); store.seen(this.hostId, m.result).catch(() => {}) }
            p.resolve(m.result)
          } else p.reject(new Error(String(m.error || 'refused').slice(0, 400)))
          return
        }
        case 'out': { const c = this.children.get(m.proc); c?._out(m.fd === 2 ? 2 : 1, unb64(m.data)); return }
        case 'exit': {
          const c = this.children.get(m.proc)
          if (!c) return
          if (m.error) c._failed(`${this.name()}: ${String(m.error).slice(0, 300)}`)
          else c._exit(Number.isInteger(m.code) ? m.code : -1, typeof m.signal === 'string' ? m.signal : null)
          return
        }
        case 'pipe_open': return this.openPipe(m)
        case 'pipe_data': { const g = this.pipes.get(m.pipe); if (g && !g.stdin.writableEnded) g.stdin.write(unb64(m.data)); return }
        case 'pipe_close': { const g = this.pipes.get(m.pipe); this.pipes.delete(m.pipe); if (g) { try { g.stdin.end() } catch { /* gone */ } setTimeout(() => { try { g.kill('SIGKILL') } catch { /* gone */ } }, 2000).unref?.() } return }
        case 'http_req': return this.relay(m)
        case 'http_abort': { const a = this.relays.get(m.rid); this.relays.delete(m.rid); a?.abort(); return }
        default: return
      }
    }

    openPipe(m) {
      const grant = grants.get(m.token)
      if (!spawnGateway || !grant || grant.conn !== this || typeof m.pipe !== 'string' || this.pipes.size >= 16) {
        this.send({ t: 'pipe_close', pipe: m.pipe })
        return
      }
      let child
      try { child = spawnGateway({ runToken: grant.runToken || '', cli: grant.cli }) } catch (e) {
        log(`hosts: gateway for ${this.hostId} failed to start`, e?.message || e)
        this.send({ t: 'pipe_close', pipe: m.pipe })
        return
      }
      this.pipes.set(m.pipe, child)
      child.stdout.on('data', (d) => this.send({ t: 'pipe_data', pipe: m.pipe, data: b64(d) }))
      child.stderr.on('data', (d) => { const line = String(d).trim(); if (line) log(`hosts: gateway (${this.hostId}): ${line.slice(0, 300)}`) })
      child.stdin.on('error', () => {})
      child.on('error', () => {})
      child.on('close', () => { if (this.pipes.delete(m.pipe)) this.send({ t: 'pipe_close', pipe: m.pipe }) })
    }

    async relay(m) {
      const rid = typeof m.rid === 'string' ? m.rid.slice(0, 64) : ''
      const auth = String(m.headers?.authorization || '')
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
      const grant = grants.get(token)
      const method = String(m.method || '')
      if (!rid || m.path !== '/agent-mcp' || !agentMcpUrl || !grant || grant.conn !== this || !/^(GET|POST|DELETE)$/.test(method)) {
        this.send({ t: 'http_head', rid, status: 404, headers: { 'content-type': 'application/json' } })
        this.send({ t: 'http_body', rid, data: b64('{"error":"not found"}') })
        this.send({ t: 'http_end', rid })
        return
      }
      const abort = new AbortController()
      this.relays.set(rid, abort)
      const headers = {}
      for (const k of ['authorization', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']) if (typeof m.headers?.[k] === 'string') headers[k] = m.headers[k].slice(0, 2000)
      try {
        const res = await fetchImpl(agentMcpUrl, { method, headers, body: method === 'POST' ? unb64(m.body) : undefined, signal: abort.signal })
        const out = {}
        for (const k of ['content-type', 'mcp-session-id', 'cache-control', 'mcp-protocol-version']) { const v = res.headers.get(k); if (v) out[k] = v }
        this.send({ t: 'http_head', rid, status: res.status, headers: out })
        if (res.body) for await (const chunk of res.body) { if (abort.signal.aborted) break; this.send({ t: 'http_body', rid, data: b64(chunk) }) }
      } catch (e) {
        if (!abort.signal.aborted) log(`hosts: relay for ${this.hostId} failed`, e?.message || e)
      } finally {
        this.relays.delete(rid)
        this.send({ t: 'http_end', rid })
      }
    }

    /** The socket closed: everything that was running there has stopped. */
    gone(reason) {
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(Object.assign(new Error(reason), { code: 'HOST_OFFLINE' })) }
      this.pending.clear()
      for (const c of this.children.values()) c._lost(reason)
      this.children.clear()
      for (const g of this.pipes.values()) { try { g.kill('SIGKILL') } catch { /* gone */ } }
      this.pipes.clear()
      for (const a of this.relays.values()) a.abort()
      this.relays.clear()
      // Only this connection's: a replaced socket closing late must not take the new one's.
      for (const [t, g] of grants) if (g.conn === this) grants.delete(t)
    }
  }

  async function onConnection(ws, req, host) {
    ws.on('error', (e) => { log(`hosts: socket error (${host.id}): ${e?.message || e}`); try { ws.terminate() } catch { /* gone */ } })
    const prior = conns.get(host.id)
    if (prior) { prior.gone(`${host.name} reconnected; the run there was cut off.`); try { prior.ws.close(4409, 'replaced') } catch { /* gone */ } }
    const conn = new Conn(host.id, ws)
    conns.set(host.id, conn)
    log(`hosts: ${host.name} connected`)
    const ping = setInterval(() => {
      if (Date.now() - conn.lastHeard > SILENT_MS) { try { ws.terminate() } catch { /* gone */ } return }
      conn.send({ t: 'ping', at: Date.now() })
    }, PING_MS)
    ping.unref?.()
    ws.on('message', (data, isBinary) => {
      if (isBinary) return
      let m
      try { m = JSON.parse(String(data)) } catch { return }
      if (!m || typeof m !== 'object') return
      try { conn.onFrame(m) } catch (e) { log(`hosts: frame from ${host.id} failed`, e?.message || e) }
    })
    ws.on('close', () => {
      clearInterval(ping)
      if (conns.get(host.id) === conn) conns.delete(host.id)
      conn.gone(`Lost the connection to ${host.name}.`)
      log(`hosts: ${host.name} disconnected`)
    })
  }

  return {
    /** Answer the runners' upgrades on `server`; every other path is left alone. */
    attach(server) {
      server.on('upgrade', async (req, socket, head) => {
        if (String(req.url || '').split('?')[0] !== HOSTS_CONNECT_PATH) return
        socket.on('error', () => {})
        const auth = String(req.headers.authorization || '')
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
        const id = String(req.headers['x-totem-host'] || '')
        let host = null
        let broken = false
        try { host = HOST_ID.test(id) ? await store.verify(id, token) : null } catch (e) { broken = true; log('hosts: verify failed', e?.message || e) }
        wss.handleUpgrade(req, socket, head, (ws) => {
          // Refused after the upgrade, with a close code, so the runner can tell
          // "removed: pair again" (4401) from a network failure and stop retrying.
          // A store that cannot be read is neither: the runner tries again later.
          if (broken) { ws.close(1013, 'try again later'); return }
          if (!host) { ws.close(4401, 'unknown computer'); return }
          onConnection(ws, req, host).catch((e) => { log('hosts: connection failed', e?.message || e); try { ws.close(1011) } catch { /* gone */ } })
        })
      })
    },

    /** The live connection for a host, once it has said hello; null when offline. */
    conn(id) {
      const c = conns.get(id)
      return c?.hello ? c : null
    },

    status(id) {
      const c = conns.get(id)
      return c?.hello ? { online: true, connectedAt: c.connectedAt, hello: c.hello, running: c.children.size } : { online: false }
    },

    /** Close a host's socket (it was removed). Its runner hears 4401 when it tries again. */
    drop(id, reason = 'removed') {
      const c = conns.get(id)
      if (!c) return
      conns.delete(id)
      c.gone(`${c.name()} was removed from Totem.`)
      try { c.ws.close(4401, reason) } catch { /* gone */ }
    },

    close() {
      for (const c of conns.values()) { c.gone('Totem is shutting down.'); try { c.ws.close(1001, 'shutting down') } catch { /* gone */ } }
      conns.clear()
      wss.close()
    },
  }
}
