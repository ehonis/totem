// mcp-gateway.ts — one MCP server to rule them all.
//
// The problem this solves: every agent runtime (cursor-agent, codex, claude,
// opencode) is its own MCP *client* with its own config and its own auth store.
// Wiring N app servers into M runtimes is an N×M setup-and-auth chore.
//
// This gateway collapses that. It is a single MCP server that the runtimes
// connect to. Behind the scenes it is itself an MCP *client* to every enabled
// server in data/mcp-manifest.json (Calendar, Plaud, …), holding their auth in
// one place, plus Totem's in-process local tasks. It aggregates those tools under one roof —
// namespaced as `<serverId>__<toolName>` — and routes each tool call to the
// right downstream server. So a runtime registers ONE connection (this script)
// and instantly sees every app's tools.
//
// Transport to the runtime: MCP stdio (newline-delimited JSON-RPC 2.0 on
// stdin/stdout). Transport to downstreams: stdio (child process) or Streamable
// HTTP. Zero external dependencies — pure Node, matching the bridge's ethos.
//
// Usage:
//   node mcp-gateway.ts            # serve over stdio (what runtimes spawn)
//   node mcp-gateway.ts --status   # connect to all downstreams, print JSON
//                                    # health (per-server tool counts), exit
//
// Manifest path comes from $MCP_MANIFEST_FILE, else ./data/mcp-manifest.json.

import { spawn } from 'node:child_process'
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { isEntry } from './scripts/is-entry.ts'
import { killTree } from './scripts/kill-tree.ts'

import { toolRecorder, toolUsageFile, type RecordTool, type ToolSource } from './logs/tool-usage.ts'
import { createActionLog } from './logs/store.ts'
import { createTodoCommands } from './todos/commands.ts'
import { createT3ThreadFinder, gatewayT3Call } from './todos/t3-lookup.ts'
import { closeTodoDatabase, openTodoDatabase } from './todos/db.ts'
import { createTodoMcpClient } from './todos/mcp.ts'
import { createListMcpClient } from './lists/mcp.ts'
import { createListService } from './lists/service.ts'
import { retiredToolMessage } from './http/retired.ts'
import { createTodoService } from './todos/service.ts'
import { createProjectStore, validProjectId } from './chat/projects.ts'
import { GATEWAY_FAMILIES } from './mcp/registry/index.ts'
import { currentName, GATEWAY_ID, listedNames, OLD_GATEWAY_NAMES, splitName, withCurrentNames } from './mcp/registry/names.ts'
import { gatewayInstructions } from './mcp/registry/instructions.ts'
import { FIND_TOOLS, findTools, ON_DEMAND_ENV, onDemandInstructions, onDemandRun, parts, realCall, standIns } from './mcp/registry/on-demand.ts'
import { run } from './mcp/registry/run.ts'
import { voiceRefusal, VOICE_RUN_ENV } from './home/voice/outward.ts'

const HERE = import.meta.dirname
const MANIFEST_FILE = process.env.MCP_MANIFEST_FILE || join(HERE, 'data', 'mcp-manifest.json')
// OAuth tokens the bridge stored for remote servers (one file per server id). The
// gateway reads these to authenticate, and refreshes them in place when they age.
const OAUTH_DIR = process.env.GATEWAY_OAUTH_DIR || join(HERE, 'secrets', 'gateway-oauth')
const PROTOCOL_VERSION = '2025-06-18'
// 1.2.0: the `goals` builtin joined `tasks` and `strava`, adding goals__* to the
// aggregated surface. Bumped so a client that cached the old tool list re-reads it.
// 1.2.1: goal tools explicitly advertise weekly, monthly, quarterly, and yearly periods.
// 1.3.0 adds the in-process lists__* surface.
// 1.4.0 adds search__everything and search__read.
// 1.5.0 adds apple__* (Messages, Contacts, Photos) when the bridge has them.
// 1.6.0 adds threads__list and threads__read (the owner's other chats).
// 1.7.0 adds screen__screenshot and screen__get_status when the bridge has them.
// 1.8.0 adds gmail__* (search, read, labels, trash, drafts; no send).
// 1.9.0 adds totems__list, totems__ask, totems__wait and totems__invite (totems in a chat).
// 1.10.0 adds drive__* (Google Drive files, Sheets and Docs; no sharing, no permanent delete).
// 1.11.0 adds threads__create and threads__projects (making chats in projects and folders).
// 1.12.0 adds the in-process recs__* surface (the recommendations ledger).
// 1.13.0 adds away__list and away__propose (trips and days off; propose stages an inbox item).
// 1.14.0 names the chat run on its calls to the bridge (x-totem-run), so a staged proposal answers that chat.
// 1.15.0 sends a call that names a routed target (a T3 Code machine's environmentId) to that target's own connection.
// 1.16.0 adds usage__get_current, usage__get_history and usage__limit_report (AI subscription usage, read-only).
// 1.17.0 adds usage__forecast and usage__plan (where usage is heading, and when a job of a given size fits).
// 1.18.0 adds home__* (Home Assistant devices and automations) when the bridge has HA set up.
// 1.19.0 adds finance__* reports and proposals when Money is configured.
// 1.20.0 removes goals__* and recs__*; calling one says it is gone (http/retired.ts).
// 1.21.0 drops the retired task fields (area, ventureTag, projectId, the status doing); sending one is refused.
// 1.22.0 names tools <app>__<verb>[_<object>] (tasks__list, chats__*) and drops a repeat of a server's id; old names still work, unlisted (mcp/registry/names.ts).
// 1.23.0 lists <app>__find_tools and <app>__call_tool in place of a big app's tools, in runs the bridge says may (mcp/registry/on-demand.ts).
const GATEWAY_INFO = { name: GATEWAY_ID, version: '1.23.0' }
export const NS = '__' // namespace separator: <serverId>__<toolName>

// How long a downstream gets to come up. Only the handshake and the tool listing
// are timed. A tool call never is: ask_questions waits on the owner for hours,
// and totems and long manifest tools are slow by design (AGENTS.md, "A question
// can wait for hours"). Without these, one server that never answers kept the
// gateway from serving anything, built-ins included. Env overrides are for tests.
const envMs = (name, fallback) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}
export const DEFAULT_TIMEOUTS = Object.freeze({
  handshakeMs: envMs('MCP_GATEWAY_HANDSHAKE_MS', 30_000), // initialize + notifications/initialized; npx cold starts are slow
  pageMs: envMs('MCP_GATEWAY_PAGE_MS', 15_000), // each tools/list page
  serverMs: envMs('MCP_GATEWAY_SERVER_MS', 45_000), // all of the above, per server
  // How long tools/list waits for the connects before answering with the servers ready.
  // Claude Code gives up on a list after about 30 s and then shows no tools at all, so one
  // slow server (a remote one whose OAuth refresh hangs) cost every Totem chat its tools.
  // Servers that connect later are announced with notifications/tools/list_changed.
  listMs: envMs('MCP_GATEWAY_LIST_MS', 20_000),
  maxPages: 50, // a server whose cursor never ends stops here
})

const seconds = (ms) => (ms < 1000 ? `${ms}ms` : `${Math.round(ms / 1000)}s`)

function timeoutError(phase, message) {
  const e: any = new Error(message)
  e.timedOut = true
  e.phase = phase
  return e
}

const noAnswer = (phase, ms) => timeoutError(phase, `no answer to ${phase} after ${seconds(ms)}`)

// Every page of tools/list, up to maxPages, stopping early on a cursor seen before.
// A server that pages forever otherwise loops here, growing memory, for good.
async function listPages(fetchPage, maxPages) {
  const tools = new Map()
  const seen = new Set()
  let cursor
  for (let page = 0; page < maxPages; page++) {
    const res = await fetchPage(cursor)
    for (const t of res?.tools || []) if (t?.name && !tools.has(t.name)) tools.set(t.name, t)
    cursor = res?.nextCursor
    if (!cursor) return { tools: [...tools.values()] }
    if (seen.has(cursor)) return { tools: [...tools.values()], warning: `tools/list repeated a cursor; kept ${tools.size} tools` }
    seen.add(cursor)
  }
  return { tools: [...tools.values()], warning: `tools/list still paging after ${maxPages} pages; kept ${tools.size} tools` }
}

// stderr only — stdout is the JSON-RPC channel and must stay clean.
const logErr = (...a) => process.stderr.write(`${new Date().toISOString()} [gateway] ${a.join(' ')}\n`)

// ---------------------------------------------------------------------------
// OAuth token store (shared with the bridge, which runs the interactive flow).
// ---------------------------------------------------------------------------

async function loadToken(id) {
  try { return JSON.parse(await readFile(join(OAUTH_DIR, `${id}.json`), 'utf8')) }
  catch { return null }
}

async function saveToken(id, token) {
  await mkdir(OAUTH_DIR, { recursive: true })
  const path = join(OAUTH_DIR, `${id}.json`)
  const tmp = `${path}.${randomUUID()}.tmp`
  await writeFile(tmp, JSON.stringify({ ...token, updatedAt: new Date().toISOString() }, null, 2))
  await rename(tmp, path)
}

// A refresh token is spent the moment the authorization server reads it, and the
// one it hands back is the only one that works afterwards. So a refresh, once
// sent, is never aborted by its caller's deadline or by close(): it runs to the
// end on its own timeout and saves what it got, and a caller that stops waiting
// only stops waiting (unlessAborted). The gateway waits for these before exiting.
const REFRESH_TIMEOUT_MS = 60_000
const refreshes = new Set()

function refreshToken(id, token) {
  const run = exchangeRefreshToken(id, token)
  refreshes.add(run)
  run.then(() => refreshes.delete(run), () => refreshes.delete(run))
  return run
}

export const settleRefreshes = () => Promise.allSettled([...refreshes])

// The caller's view of `promise`: rejects when `signal` aborts, leaving it running.
function unlessAborted(promise, signal) {
  return new Promise<any>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

// Exchange the refresh token for a fresh access token and persist it, so the next
// gateway spawn (and every provider behind it) inherits the renewed credential.
async function exchangeRefreshToken(id, token) {
  if (!token?.refreshToken || !token?.tokenEndpoint) throw new Error('no refresh token')
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token.refreshToken, client_id: token.clientId })
  if (token.scope) body.set('scope', token.scope)
  if (token.resource) body.set('resource', token.resource)
  const headers: any = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }
  if (token.clientSecret) headers.authorization = `Basic ${Buffer.from(`${token.clientId}:${token.clientSecret}`).toString('base64')}`
  const r = await fetch(token.tokenEndpoint, { method: 'POST', headers, body: body.toString(), signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS) })
  if (!r.ok) throw new Error(`token refresh failed (HTTP ${r.status})`)
  const j: any = await r.json()
  if (!j.access_token) throw new Error('refresh returned no access_token')
  const next = {
    ...token,
    accessToken: j.access_token,
    refreshToken: j.refresh_token || token.refreshToken,
    expiresAt: j.expires_in ? Date.now() + Number(j.expires_in) * 1000 : 0,
  }
  await saveToken(id, next)
  return next
}

async function ensureFreshToken(id, token) {
  if (!token) return token
  const expiringSoon = token.expiresAt && token.expiresAt < Date.now() + 60_000
  if (expiringSoon && token.refreshToken) {
    try { return await refreshToken(id, token) } catch (e) { logErr(`token refresh for "${id}" failed:`, e.message || e); return token }
  }
  return token
}

// ---------------------------------------------------------------------------
// Downstream clients. Each speaks MCP as a *client* to one app server and
// exposes a uniform { start, listTools, callTool, close } surface to the hub.
// ---------------------------------------------------------------------------

// JSON-RPC over a child process's stdio (the common, headless-friendly case:
// npx @cocal/google-calendar-mcp and similar local connectors).
class StdioClient {
  declare warning: any
  declare closed: any
  declare pending: any
  declare nextId: any
  declare child: any
  declare phase: any
  declare timeouts: any
  declare spec: any
  declare id: any
  constructor(id, spec, timeouts = DEFAULT_TIMEOUTS) {
    this.id = id
    this.spec = spec
    this.timeouts = timeouts
    this.phase = null
    this.child = null
    this.nextId = 1
    this.pending = new Map()
    this.closed = false
  }

  async start() {
    this.child = spawn(this.spec.command, this.spec.args || [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(this.spec.env || {}) },
    })
    this.child.on('error', (e) => this.fail(e))
    this.child.on('exit', (code) => this.fail(new Error(`exited (code ${code})`)))
    // Surface downstream stderr into our stderr for debugging, prefixed.
    createInterface({ input: this.child.stderr }).on('line', (l) => {
      if (l.trim()) logErr(`<${this.id}>`, l)
    })
    const rl = createInterface({ input: this.child.stdout })
    rl.on('line', (line) => {
      const t = line.trim()
      if (t) this.onMessage(t)
    })
    await this.handshake()
  }

  fail(err) {
    if (this.closed) return
    this.closed = true
    const e = err instanceof Error ? err : new Error(String(err))
    for (const { reject } of this.pending.values()) reject(e)
    this.pending.clear()
  }

  write(obj) {
    if (!this.child || this.closed) throw new Error(`${this.id} not running`)
    this.child.stdin.write(`${JSON.stringify(obj)}\n`)
  }

  // `timeoutMs` is for the handshake and listing, and an unattended tools/call (a chat's
  // wait, chat/waits.ts); a call an agent makes passes none.
  request(method, params, timeoutMs = 0) {
    const id = this.nextId++
    return new Promise<any>((resolve, reject) => {
      let timer = null
      const settle = (fn) => (value) => { clearTimeout(timer); fn(value) }
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) })
      if (timeoutMs) {
        timer = setTimeout(() => {
          this.pending.delete(id)
          // Tell the server to stop (MCP cancellation), so a timed-out read does not run on. Never for
          // initialize, which the spec says is not cancelled; a missed handshake closes the server instead.
          if (method !== 'initialize') { try { this.notify('notifications/cancelled', { requestId: id, reason: 'timed out' }) } catch { /* gone */ } }
          reject(noAnswer(method, timeoutMs))
        }, timeoutMs)
      }
      try { this.write({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) }
      catch (e) { this.pending.delete(id); clearTimeout(timer); reject(e) }
    })
  }

  notify(method, params?) {
    this.write({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })
  }

  onMessage(text) {
    let msg
    try { msg = JSON.parse(text) } catch { return }
    // Response to one of our requests.
    if (msg.id != null && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message || 'downstream error'))
      else p.resolve(msg.result)
      return
    }
    // Server-initiated request: we can't satisfy roots/sampling, but we must not
    // leave it hanging. Answer ping; politely decline the rest.
    if (msg.id != null && msg.method) {
      if (msg.method === 'ping') this.write({ jsonrpc: '2.0', id: msg.id, result: {} })
      else this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not supported by gateway' } })
    }
  }

  // notifications/initialized is a write to a pipe with no answer, so only
  // initialize needs a timer here.
  async handshake() {
    this.phase = 'initialize'
    await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: GATEWAY_INFO,
    }, this.timeouts.handshakeMs)
    this.phase = 'notifications/initialized'
    this.notify('notifications/initialized')
  }

  async listTools() {
    this.phase = 'tools/list'
    const { tools, warning } = await listPages((cursor) => this.request('tools/list', cursor ? { cursor } : undefined, this.timeouts.pageMs), this.timeouts.maxPages)
    this.warning = warning
    return tools
  }

  callTool(name, args, { timeoutMs = 0 } = {}) {
    return this.request('tools/call', { name, arguments: args || {} }, timeoutMs)
  }

  // The whole tree, not just the child: an npx launcher's server is a grandchild.
  // A server that timed out gets SIGKILL, since one that ignored us may ignore SIGTERM too.
  close(signal = 'SIGTERM') {
    this.fail(new Error(`${this.id} closed`))
    if (this.child && this.child.exitCode == null && this.child.signalCode == null) killTree(this.child, signal)
  }
}

// JSON-RPC over MCP Streamable HTTP (remote servers like mcp.plaud.ai). Handles
// both the application/json and text/event-stream response shapes, and carries
// the Mcp-Session-Id handed back at initialize. OAuth-gated servers answer the
// initialize POST with 401 — we surface that as a clear needs-auth error rather
// than hanging; automated OAuth is a planned follow-up.
class HttpClient {
  declare warning: any
  declare aborter: any
  declare closed: any
  declare token: any
  declare sessionId: any
  declare nextId: any
  declare phase: any
  declare timeouts: any
  declare spec: any
  declare id: any
  declare signsIn: boolean
  // `signsIn: false` is Totem's own bridge, reached with the bearer in `spec.headers`. Every
  // other server uses the OAuth token stored for it, whatever its manifest entry says it is.
  constructor(id, spec, timeouts = DEFAULT_TIMEOUTS, { signsIn = true } = {}) {
    this.id = id
    this.spec = spec
    this.signsIn = signsIn
    this.timeouts = timeouts
    this.phase = null
    this.nextId = 1
    this.sessionId = null
    this.token = null
    this.closed = false
    // Aborts every request still in flight when the client is closed.
    this.aborter = new AbortController()
  }

  headers() {
    return {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(this.spec.headers || {}),
      ...(this.token?.accessToken ? { authorization: `Bearer ${this.token.accessToken}` } : {}),
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
    }
  }

  async rpc(method, params, opts = {}) {
    return await this._rpc(method, params, opts, true)
  }

  // A single 401 → refresh → retry: a stored token may have lapsed since the last
  // gateway run. If refresh fails (or there's nothing to refresh with), surface
  // needsAuth so the dashboard prompts a fresh sign-in.
  // `timeoutMs` (handshake and listing only; tools/call passes none) covers the
  // fetch and the body read: an SSE response can send headers and then stall.
  async _rpc(method, params, { notification = false, timeoutMs = 0 } = {}, allowRefresh = true) {
    const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : null
    const signal = timeout ? AbortSignal.any([this.aborter.signal, timeout]) : this.aborter.signal
    try {
      return await this._send(method, params, { notification, timeoutMs, signal }, allowRefresh)
    } catch (e) {
      if (timeout?.aborted && !this.aborter.signal.aborted) throw noAnswer(method, timeoutMs)
      if (this.aborter.signal.aborted) throw new Error(`${this.id} closed`)
      throw e
    }
  }

  async _send(method, params, { notification, timeoutMs, signal }, allowRefresh) {
    const body: any = { jsonrpc: '2.0', method, ...(params ? { params } : {}) }
    if (!notification) body.id = this.nextId++
    const res = await fetch(this.spec.url, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal })
    const sid = res.headers.get('mcp-session-id')
    if (sid) this.sessionId = sid
    if (res.status === 401 || res.status === 403) {
      if (allowRefresh && this.signsIn) {
        try {
          // Try a token refresh first; if there's nothing to refresh with (e.g.
          // GitHub OAuth Apps issue no refresh token), reload from disk — the
          // bridge may have written a freshly re-authenticated token (e.g. with
          // wider scopes) since this gateway process started.
          if (this.token?.refreshToken) this.token = await unlessAborted(refreshToken(this.id, this.token), signal)
          else {
            const reloaded = await loadToken(this.id)
            if (reloaded?.accessToken && reloaded.accessToken !== this.token?.accessToken) this.token = reloaded
            else throw new Error('no fresher token')
          }
          // The retry keeps the first request's deadline: a write past it is never sent.
          return await this._send(method, params, { notification, timeoutMs, signal }, false)
        } catch {}
      }
      const e: any = new Error('needs authentication')
      e.needsAuth = true
      throw e
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (notification || res.status === 202) return null
    return await this.readRpcResult(res, body.id)
  }

  // A Streamable-HTTP response is either a single JSON-RPC object or an SSE
  // stream of them. Either way we want the result whose id matches our request.
  async readRpcResult(res, wantId) {
    const ctype = res.headers.get('content-type') || ''
    const text = await res.text()
    let payload = null
    if (ctype.includes('text/event-stream')) {
      for (const block of text.split(/\n\n/)) {
        const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('')
        if (!data) continue
        try {
          const obj = JSON.parse(data)
          if (obj.id === wantId) { payload = obj; break }
          if (payload == null) payload = obj
        } catch {}
      }
    } else {
      try { payload = JSON.parse(text) } catch { throw new Error('bad JSON from server') }
    }
    if (!payload) throw new Error('empty response')
    if (payload.error) throw new Error(payload.error.message || 'downstream error')
    return payload.result
  }

  async start() {
    this.phase = 'initialize'
    if (this.signsIn) {
      this.token = await unlessAborted(ensureFreshToken(this.id, await loadToken(this.id)), this.aborter.signal)
    }
    await this.rpc('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: GATEWAY_INFO }, { timeoutMs: this.timeouts.handshakeMs })
    this.phase = 'notifications/initialized'
    await this.rpc('notifications/initialized', undefined, { notification: true, timeoutMs: this.timeouts.handshakeMs })
  }

  async listTools() {
    this.phase = 'tools/list'
    const { tools, warning } = await listPages((cursor) => this.rpc('tools/list', cursor ? { cursor } : undefined, { timeoutMs: this.timeouts.pageMs }), this.timeouts.maxPages)
    this.warning = warning
    return tools
  }

  callTool(name, args, { timeoutMs = 0 } = {}) {
    return this.rpc('tools/call', { name, arguments: args || {} }, { timeoutMs })
  }

  close() {
    this.closed = true
    this.aborter.abort()
  }
}

// ---------------------------------------------------------------------------
// Built-in downstreams: local in-process capabilities plus selected slices of
// the BRIDGE's own MCP server (/mcp), re-served under short namespaces.
//
// The bridge holds connectors that are not MCP servers of their own — Strava is
// the first — and exposes them as totem_strava_* tools on /mcp for ChatGPT and
// Claude. The local agent CLIs talk to this gateway, not to /mcp, so without
// this they would have no tool for "how far did I ride". Local tasks do not dial
// the bridge: they open the same SQLite database directly, so they need no
// BRIDGE_SECRET and cannot recurse. Rather than teach every runtime a second
// connection for Strava, the gateway dials the bridge over loopback with
// the bridge secret and shows only the matching tools, renamed
// (totem_strava_get_mileage → strava__get_mileage). The rest of /mcp — the
// calendar/note writes and the approval gate — is deliberately NOT re-served
// here: the CLIs have Calendar via the manifest and local tasks in process, and an
// agent queueing prompts for another agent is a loop nobody asked for.
//
// Credentials come from the environment (the bridge exports them to the CLIs it
// spawns) or from the repo's .env (for a Claude Code session started from a
// terminal). Without a secret, local tasks still work and the Strava slice is omitted.
// ---------------------------------------------------------------------------
const BUILTIN_SERVERS: Record<string, { description: string; strip: string; tools: Set<string> }> = Object.fromEntries([
  ...GATEWAY_FAMILIES.map((f) => [f.id, { description: f.about, strip: `totem_${f.id}_`, tools: new Set(f.tools.map((t) => t.name)) }]),
  // Only inside a chat run: the bridge hands each run a token in TOTEM_BROWSER_TOKEN,
  // which binds the tools to that chat.
  [run.id, { description: run.about, strip: '', tools: new Set(run.tools.filter((t) => t.gateway !== false).map((t) => t.name)) }],
])

// Inside a chat run, which run is calling: a proposal it stages through the
// bridge then remembers the chat that asked (chat/inbox-outcome.ts). The token
// is the run's /agent-mcp key; Grok Build passes only TOTEM_BROWSER_TOKEN, the same one.
export function runHeader(env = process.env) {
  const token = [env.TOTEM_RUN_TOKEN, env.TOTEM_BROWSER_TOKEN].find((t) => t && !t.includes('${'))
  return token ? { 'x-totem-run': token } : {}
}

function unavailableConnector(name) {
  const fail = async () => { throw new Error(`${name} task sync is not configured`) }
  return {
    create: fail,
    rename: fail,
    updateLinked: fail,
    appendNote: fail,
    bulk: fail,
    refreshTask: fail,
    share: fail,
  }
}

/**
 * `t3Call`: T3 Code's tools, for linking a thread by its id alone (todos/t3-lookup.ts);
 * the gateway passes its own `t3code` connection.
 */
function defaultTaskClient({ t3Call }: any = {}) {
  const databaseFile = process.env.TODO_DATABASE_FILE || join(HERE, 'data', 'todos.db')
  const actionLog = createActionLog({
    file: process.env.ACTION_LOG_FILE || join(HERE, 'data', 'action-log.jsonl'),
    log: (...parts) => logErr(...parts),
  } as any)
  // Whichever process opens the file first runs its migrations; their notes go to the log.
  const db = openTodoDatabase({ file: databaseFile, actionLog })
  // A task's folder is one of the owner's chat projects, read from the same files the bridge keeps.
  const projectsDir = process.env.CHAT_PROJECTS_DIR || join(HERE, 'data', 'chat-projects')
  const service = createTodoService({
    db,
    actionLog,
    folderExists: (id) => validProjectId(id) && existsSync(join(projectsDir, id, 'project.json')),
  } as any)
  const commands = createTodoCommands({
    service,
    sheet: unavailableConnector('Google Sheet'),
    maintenance: { async purgeDeleted() { throw new Error('Task maintenance is unavailable through MCP') } },
    t3Finder: createT3ThreadFinder({ call: t3Call } as any),
  } as any)
  const client = createTodoMcpClient({ service, commands, folders: gatewayTaskFolders(projectsDir) })
  const close = client.close.bind(client)
  client.close = () => {
    close()
    closeTodoDatabase(db)
  }
  return client
}

// Inside a chat run, the chat a task tool call came from: the bridge answers for
// the run token (/api/chat/run-context), so a task made there is filed in the
// chat's folder and linked to it. Outside a run there is no chat.
export function gatewayTaskFolders(projectsDir, { env = process.env, fetchImpl = fetch } = {}) {
  const store = createProjectStore({ dir: projectsDir })
  async function call(path, init = {}) {
    const run = runHeader(env)
    const creds = bridgeCredentials()
    if (!run['x-totem-run'] || !creds) return null
    const url = creds.url.replace(/\/mcp$/, path)
    const res = await fetchImpl(url, {
      ...init,
      headers: { authorization: `Bearer ${creds.secret}`, 'content-type': 'application/json', ...run },
      signal: AbortSignal.timeout(5000),
    })
    return res.ok ? res.json() : null
  }
  return {
    list: () => store.list(),
    chat: () => call('/api/chat/run-context'),
    async linkChat(_session, _chat, taskId) {
      const r = await call('/api/chat/run-context/task', { method: 'POST', body: JSON.stringify({ taskId }) })
      if (!r) throw new Error('the chat could not be linked')
    },
  }
}

function defaultListClient() {
  const databaseFile = process.env.TODO_DATABASE_FILE || join(HERE, 'data', 'todos.db')
  const actionLog = createActionLog({
    file: process.env.ACTION_LOG_FILE || join(HERE, 'data', 'action-log.jsonl'),
    log: (...parts) => logErr(...parts),
  } as any)
  // Whichever process opens the file first runs its migrations; their notes go to the log.
  const db = openTodoDatabase({ file: databaseFile, actionLog })
  const service = createListService({ db, actionLog } as any)
  const client = createListMcpClient({ service })
  const close = client.close.bind(client)
  client.close = () => { close(); closeTodoDatabase(db) }
  return client
}

function parseEnvFile(file) {
  const out = {}
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(?:#.*)?$/)
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  } catch { /* no .env here */ }
  return out
}

let bridgeCredsCache
function bridgeCredentials() {
  if (bridgeCredsCache !== undefined) return bridgeCredsCache
  const file: any = parseEnvFile(join(HERE, '.env'))
  const secret = process.env.BRIDGE_SECRET || file.BRIDGE_SECRET || ''
  const port = process.env.BRIDGE_PORT || file.BRIDGE_PORT || '8787'
  bridgeCredsCache = secret ? { secret, port, url: `http://127.0.0.1:${port}/mcp` } : null
  return bridgeCredsCache
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function rewriteSchemaDescriptions(node: any, rewrite: (text: string) => string): any {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) {
    let changed = false
    const next = node.map((item) => {
      const updated = rewriteSchemaDescriptions(item, rewrite)
      if (updated !== item) changed = true
      return updated
    })
    return changed ? next : node
  }
  let changed = false
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(node)) {
    let updated = v
    if (k === 'description' && typeof v === 'string') {
      updated = rewrite(v)
    } else if (v && typeof v === 'object') {
      updated = rewriteSchemaDescriptions(v, rewrite)
    }
    if (updated !== v) changed = true
    out[k] = updated
  }
  return changed ? out : node
}

/**
 * Rewrite `/mcp` tool names referenced inside a gateway slice's descriptions and
 * schemas to the names the gateway caller actually sees (`<id>__<tool>`). Only
 * exact tool names in this slice (and `<strip>*` wildcards for family prefixes)
 * are rewritten, leaving unrelated identifiers such as `totem_alarm_` untouched.
 */
export function rewriteToolDescriptions(tools: any[], { id, strip }: { id: string; strip: string }) {
  if (!strip || !tools.length) return tools
  const map = new Map<string, string>()
  for (const t of tools) {
    if (t?.name) map.set(`${strip}${t.name}`, `${id}${NS}${t.name}`)
  }
  const hasWildcard = strip.endsWith('_')
  if (hasWildcard) map.set(`${strip}*`, `${id}${NS}*`)
  if (!map.size) return tools
  const exactKeys = [...map.keys()].filter((k) => !k.endsWith('*')).sort((a, b) => b.length - a.length)
  const parts: string[] = []
  if (exactKeys.length) parts.push(`(?:${exactKeys.map(escapeRe).join('|')})(?![A-Za-z0-9_])`)
  if (hasWildcard) parts.push(`${escapeRe(strip)}\\*(?![A-Za-z0-9_*])`)
  const re = new RegExp(`(?<![A-Za-z0-9_])(?:${parts.join('|')})`, 'g')
  // An older bridge's descriptions name its tools as it lists them (TotemSliceClient.listTools).
  const rewrite = (text: string) => withCurrentNames(text, new Set()).replace(re, (m) => map.get(m) ?? m)
  return tools.map((tool) => {
    const description = typeof tool.description === 'string' ? rewrite(tool.description) : tool.description
    const inputSchema = tool.inputSchema ? rewriteSchemaDescriptions(tool.inputSchema, rewrite) : tool.inputSchema
    const outputSchema = tool.outputSchema ? rewriteSchemaDescriptions(tool.outputSchema, rewrite) : tool.outputSchema
    if (description === tool.description && inputSchema === tool.inputSchema && outputSchema === tool.outputSchema) {
      return tool
    }
    return {
      ...tool,
      ...(description !== undefined ? { description } : {}),
      ...(inputSchema !== undefined ? { inputSchema } : {}),
      ...(outputSchema !== undefined ? { outputSchema } : {}),
    }
  })
}

// One HttpClient shared by all built-in slices at the same endpoint and headers (the
// bridge's /mcp, and /agent-mcp for `browser`): one initialize, one
// notifications/initialized, one tools/list, and one Mcp-Session-Id per gateway session.
class SharedHttpClient {
  declare client: HttpClient
  declare timeouts: any
  declare listed: Promise<any[]> | null
  declare closed: boolean
  declare connect: () => HttpClient
  constructor(id, spec, timeouts = DEFAULT_TIMEOUTS) {
    // The bearer in its headers is the whole sign-in: a stored OAuth token is never for it.
    this.connect = () => new HttpClient(id, spec, timeouts, { signsIn: false })
    this.client = this.connect()
    this.timeouts = timeouts
    this.listed = null
    this.closed = false
  }

  get phase() { return this.client.phase }
  get warning() { return this.client.warning }

  // Every slice hangs on this one handshake, so a failure that came back quickly (a dropped
  // connection, a bridge mid-restart) is tried once more on a fresh client. Silence is
  // not: it has already spent its deadline. Neither is a refused bearer.
  async handshake() {
    const attempt = async () => {
      await this.client.start()
      return await this.client.listTools()
    }
    try {
      return await attempt()
    } catch (err) {
      if (err?.timedOut || err?.needsAuth || this.closed) throw err
      this.client.close()
      this.client = this.connect()
      return await attempt()
    }
  }

  discover() {
    if (this.listed) return this.listed
    const { serverMs } = this.timeouts
    let budget
    const timed = Promise.race([
      this.handshake(),
      new Promise<any>((_, reject) => {
        budget = setTimeout(() => {
          const phase = this.client.phase || 'initialize'
          reject(timeoutError(phase, `no tool list after ${seconds(serverMs)} (still at ${phase})`))
        }, serverMs)
      }),
    ])
    this.listed = timed.then(
      (tools) => { clearTimeout(budget); return tools },
      (err) => {
        clearTimeout(budget)
        this.close()
        throw err
      },
    )
    this.listed.catch(() => {})
    return this.listed
  }

  callTool(name, args, opts?) {
    return this.client.callTool(name, args, opts)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.client.close()
  }
}

// A slice view over a shared HttpClient, presenting only the matching tools under
// short names. It never closes the connection, which the other slices use too:
// a failed handshake closes itself, and Gateway.closeAll() the rest.
class TotemSliceClient {
  declare id: string
  declare transport: SharedHttpClient
  declare strip: any
  declare tools: Set<string>
  declare onBridge: Map<string, string>
  constructor(id, transport, { tools, strip }) {
    this.id = id
    this.transport = transport
    this.tools = tools
    this.strip = strip
    this.onBridge = new Map() // the name listed here -> the bridge's own for it
  }

  get phase() { return this.transport.phase }
  get warning() { return this.transport.warning }

  async start() {}

  // A deploy changes these files up to half an hour before the bridge restarts, so the bridge
  // may still list a tool under the name it had: it is listed here under today's, and called
  // as the bridge listed it, which a newer bridge takes too.
  async listTools() {
    const sliced = []
    for (const t of await this.transport.discover()) {
      const now = currentName(t.name)
      if (!this.tools.has(now)) continue
      const name = now.slice(this.strip.length)
      this.onBridge.set(name, t.name)
      sliced.push({ ...t, name })
    }
    return this.strip ? rewriteToolDescriptions(sliced, { id: this.id, strip: this.strip }) : sliced
  }

  callTool(name, args, opts?) {
    return this.transport.callTool(this.onBridge.get(name) ?? `${this.strip}${name}`, args, opts)
  }

  close() {}
}

function sharedTransportKey(spec) {
  const headers = Object.entries(spec.headers || {}).sort(([a], [b]) => a.localeCompare(b))
  return `${spec.url || ''}\0${JSON.stringify(headers)}`
}

// A manifest server can stand in for another one when a call names a target:
//   "t3code-devbox": { "url": "…", "route": { "for": "t3code", "match": { "environmentId": "…" } } }
// Its tools are not listed. A `t3code__<tool>` call whose arguments carry every
// value in `match` goes to it instead, without those arguments. This is how Totem
// reaches each T3 Code machine directly rather than through the one it is
// connected to, so each machine sees Totem's own sign-in (docs/t3code.md).
export function serverRoute(id, spec) {
  const route = spec?.route
  if (!route || typeof route !== 'object') return null
  const target = typeof route.for === 'string' ? route.for : ''
  const match = route.match && typeof route.match === 'object' && !Array.isArray(route.match) ? route.match : null
  if (!/^[A-Za-z0-9_-]+$/.test(target) || target === id || !match) return null
  const entries = Object.entries(match)
  if (!entries.length || !entries.every(([k, v]) => k && typeof v === 'string' && v)) return null
  return { for: target, match: Object.fromEntries(entries) }
}

// How Totem names itself when it registers with a remote server (RFC 7591):
// `clientName` replaces "Totem Gateway", and `softwareId` is sent as software_id.
// T3 Code stamps a thread with the client name only for a linked environment's
// software_id, so the T3 Code connections set both (docs/t3code.md).
export function normalizeOAuthRegistration(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const clientName = typeof raw.clientName === 'string' ? raw.clientName.trim().slice(0, 100) : ''
  const softwareId = typeof raw.softwareId === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(raw.softwareId.trim()) ? raw.softwareId.trim() : ''
  if (!clientName && !softwareId) return undefined
  return { ...(clientName ? { clientName } : {}), ...(softwareId ? { softwareId } : {}) }
}

function makeClient(id, spec, timeouts, sharedClients, builtin) {
  if (spec.client) return spec.client
  if (builtin) {
    const slice = BUILTIN_SERVERS[id]
    if (!slice) throw new Error(`missing built-in slice definition for "${id}"`)
    const key = sharedTransportKey(spec)
    let shared = sharedClients.get(key)
    if (!shared) {
      shared = new SharedHttpClient('totem-bridge', spec, timeouts)
      sharedClients.set(key, shared)
    }
    return new TotemSliceClient(id, shared, slice)
  }
  if (spec.transport === 'http' || spec.url) return new HttpClient(id, spec, timeouts)
  return new StdioClient(id, spec, timeouts)
}

// ---------------------------------------------------------------------------
// The hub. Connects every enabled downstream, builds the aggregated tool table,
// and serves a single MCP server over stdio.
// ---------------------------------------------------------------------------

export class Gateway {
  declare recordTool?: RecordTool
  declare routeTools: any
  declare toolIndex: Map<string, { clientId: string; name: string }>
  declare oldNames: Map<string, string>
  declare ready: any
  declare settled: boolean
  declare connecting: any
  declare sharedClients: Map<string, SharedHttpClient>
  declare clients: any
  declare timeouts: any
  declare listClient: any
  declare taskClient: any
  declare builtins: any
  declare manifest: any
  declare tools: any
  declare onDemand: Set<string>
  declare off: Set<string>
  declare health: any
  // `builtins: false` is what the bridge passes when it runs this class
  // in-process for its own /mcp pass-through — a builtin there would be the
  // bridge dialling itself.
  // `timeouts` overrides DEFAULT_TIMEOUTS (tests use milliseconds).
  constructor(manifest, { builtins = true, taskClient, listClient, timeouts, recordTool }: any = {}) {
    if (manifest?.servers && Object.hasOwn(manifest.servers, 'tasks')) {
      throw new Error('MCP manifest server id "tasks" is reserved for Totem local tasks')
    }
    if (manifest?.servers && Object.hasOwn(manifest.servers, 'lists')) {
      throw new Error('MCP manifest server id "lists" is reserved for Totem lists')
    }
    this.recordTool = recordTool
    this.manifest = manifest
    this.builtins = builtins
    this.taskClient = taskClient
    this.listClient = listClient
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...timeouts }
    this.clients = new Map()        // id -> client
    this.sharedClients = new Map()  // key -> SharedHttpClient the built-in slices share
    this.connecting = new Set()     // clients still starting, so a shutdown can close them too
    this.ready = null               // the one connectAll() run
    this.settled = false            // connectAll() has finished: every server connected or failed
    this.health = new Map()         // id -> { ok, transport, toolCount, error, tools, timedOut, phase }
    this.toolIndex = new Map()      // listed name -> { clientId, name }: the server, and its own name for the tool
    this.oldNames = new Map()       // a name a listed tool had before -> its listed name (mcp/registry/names.ts)
    this.routeTools = new Map()     // route server id -> its tools by name (not listed; see serverRoute)
    this.tools = []                 // every tool's descriptor; what a runtime is shown is listedTools()
    this.onDemand = new Set()       // apps this run lists on demand (mcp/registry/on-demand.ts)
    this.off = new Set()            // listed names the owner switched off, for a run with any
  }

  enabledServers() {
    return Object.entries(this.manifest.servers || {}).filter(([, s]: any) => s && s.enabled !== false)
  }

  // The bridge slices, when credentials are at hand. A manifest entry with the
  // same id wins — someone who wired their own "strava" server meant it.
  builtinServers() {
    if (!this.builtins) return []
    const creds = bridgeCredentials()
    const manifestIds = new Set(this.enabledServers().map(([id]) => id))
    return Object.entries(BUILTIN_SERVERS)
      .filter(([id]) => !manifestIds.has(id))
      .flatMap(([id, def]: any): any => {
        if (id === 'tasks') {
          // Its T3 Code lookups go through this gateway's own `t3code` connection, connected by then.
          this.taskClient ||= defaultTaskClient({ t3Call: gatewayT3Call(async () => { await this.connectAll(); return this }, NS) })
          return [[id, {
            builtin: true,
            transport: 'in-process',
            client: this.taskClient,
            description: def.description,
          }]]
        }
        if (id === 'lists') {
          this.listClient ||= defaultListClient()
          return [[id, {
            builtin: true,
            transport: 'in-process',
            client: this.listClient,
            description: def.description,
          }]]
        }
        if (id === 'browser') {
          // A literal ${env:…} means the client didn't interpolate: no run, no browser.
          const token = process.env.TOTEM_BROWSER_TOKEN
          if (!token || token.includes('${')) return []
          const given = process.env.TOTEM_BROWSER_URL || ''
          const url = /^http:\/\/127\.0\.0\.1:\d+\/agent-mcp$/.test(given) ? given : `http://127.0.0.1:${creds?.port || process.env.BRIDGE_PORT || '8787'}/agent-mcp`
          return [[id, { builtin: true, transport: 'http', url, headers: { authorization: `Bearer ${token}` }, description: def.description }]]
        }
        if (!creds) return []
        return [[id, { builtin: true, transport: 'http', url: creds.url, headers: { authorization: `Bearer ${creds.secret}`, ...runHeader() }, description: def.description }]]
      })
  }

  allServers() {
    return [...this.enabledServers(), ...this.builtinServers()]
  }

  // Connect to every downstream in parallel and pull its tool list. One bad
  // server never sinks the others — it just lands in `health` with an error
  // and contributes no tools. A server that does not answer is cut off at its
  // budget (timeouts.serverMs) and closed, so this always settles. Runs once.
  connectAll() {
    this.ready ||= this.connectServers().then(() => { this.settled = true })
    return this.ready
  }

  // Whether a tools/call can go out before every server has connected: its tool is
  // listed, and no route that might take it (serverRoute, matched on these arguments) is
  // still connecting, since a route not yet up would send the call to the server itself.
  callReady(name, args) {
    if (this.settled) return true
    try {
      const { app, tool } = parts(name)
      if (this.onDemand.has(app) && tool === FIND_TOOLS) return this.health.has(app)
      ;({ name, args } = this.behind(name, args))
    } catch { return true } // callTool says what is wrong with it
    const target = this.toolIndex.get(this.canonicalName(name))
    if (!target) return false
    return !this.enabledServers().some(([id, spec]) => {
      const route = serverRoute(id, spec)
      return route && route.for === target.clientId && !this.health.has(id) &&
        Object.entries(route.match).every(([k, v]) => args?.[k] === v)
    })
  }

  async connectServers() {
    const { serverMs } = this.timeouts
    // Only Totem's own slices are built in: a manifest entry saying so is not one (home/voice/outward.ts trusts it).
    const fromManifest = new Set(this.enabledServers().map(([id]) => id))
    await Promise.all(this.allServers().map(async ([id, spec]) => {
      const builtin = spec.builtin === true && !fromManifest.has(id)
      const transport = spec.transport === 'in-process' ? 'in-process' : spec.transport === 'http' || spec.url ? 'http' : 'stdio'
      let client
      let budget
      try {
        client = makeClient(id, spec, this.timeouts, this.sharedClients, builtin)
        this.connecting.add(client)
        const rawTools = await Promise.race([
          (async () => { await client.start(); return await client.listTools() })(),
          new Promise((_, reject) => {
            budget = setTimeout(() => {
              const phase = client.phase || 'initialize'
              reject(timeoutError(phase, `no tool list after ${seconds(serverMs)} (still at ${phase})`))
            }, serverMs)
          }),
        ])
        const tools = builtin && (id === 'tasks' || id === 'lists')
          ? rewriteToolDescriptions(rawTools, { id, strip: BUILTIN_SERVERS[id].strip })
          : rawTools
        this.clients.set(id, client)
        const route = serverRoute(id, spec)
        if (route) {
          // A route lends its tools to the server it stands in for, so none are listed here.
          this.routeTools.set(id, new Map(tools.map((t) => [t.name, t])))
          this.health.set(id, { ok: true, transport, toolCount: tools.length, tools: tools.map((t) => t.name), routeFor: route.for })
          return
        }
        const listed = builtin ? null : listedNames(id, tools.map((t) => t.name))
        const nameOf = (tool) => listed?.get(tool.name) ?? tool.name
        for (const tool of tools) {
          const ns = `${id}${NS}${nameOf(tool)}`
          this.toolIndex.set(ns, { clientId: id, name: tool.name })
          if (nameOf(tool) !== tool.name) this.oldNames.set(`${id}${NS}${tool.name}`, ns)
          this.tools.push({
            ...tool,
            name: ns,
            description: `[${id}] ${tool.description || ''}`.trim(),
          })
        }
        if (builtin) this.acceptOldNames(id, fromManifest)
        this.health.set(id, {
          ok: true, transport, toolCount: tools.length, tools: tools.map(nameOf),
          ...(client.warning ? { warning: client.warning } : {}),
          ...(builtin ? { builtin: true } : {}),
        })
        if (client.warning) logErr(`downstream "${id}":`, client.warning)
      } catch (e) {
        client?.close?.(e.timedOut ? 'SIGKILL' : undefined)
        this.health.set(id, {
          ok: false, transport, toolCount: 0, needsAuth: Boolean(e.needsAuth),
          ...(e.timedOut ? { timedOut: true, phase: e.phase } : {}),
          error: e.message || String(e),
          ...(builtin ? { builtin: true } : {}),
        })
        logErr(`downstream "${id}" failed:`, e.message || e)
      } finally {
        clearTimeout(budget)
        if (client) this.connecting.delete(client)
      }
    }))
  }

  // The names one of Totem's apps had for its listed tools. Not one under the id of a server
  // the owner connected: those names are that server's.
  acceptOldNames(id: string, connected: Set<string>) {
    for (const [old, now] of OLD_GATEWAY_NAMES) {
      if (this.toolIndex.get(now)?.clientId === id && !connected.has(splitName(old).app)) this.oldNames.set(old, now)
    }
  }

  /**
   * The listed name of the tool a caller means, or null for no tool of ours. A listed name
   * is itself, whatever else it once was; one that is not listed may be an old name, which
   * is an exact string and always of the same server's tool. Every way in asks this first
   * (docs/totem-mcp-server.md → Names).
   */
  canonicalName(name: unknown): string | null {
    if (typeof name !== 'string') return null
    return this.toolIndex.has(name) ? name : this.oldNames.get(name) ?? null
  }

  /**
   * The tool behind a listed name, spelled as its server does: what a call runs, so what
   * voice, a wait and an "Always allow" judge, and what the usage log keeps. A listed name
   * can lose words that matter (a cut one) or pass to another tool; this does not.
   */
  ownName(listed: unknown): string | null {
    const target = typeof listed === 'string' ? this.toolIndex.get(listed) : null
    return target ? `${target.clientId}${NS}${target.name}` : null
  }

  listedAs(own: string): string | null {
    return [own, this.oldNames.get(own)].find((name) => name && this.ownName(name) === own) ?? null
  }

  /**
   * What the bridge says of this run (ON_DEMAND_ENV), for the client that connected. With no
   * word, or a client that is not Claude Code, every tool is listed.
   */
  startRun(client: unknown, raw = process.env[ON_DEMAND_ENV]) {
    const run = onDemandRun(raw, client)
    const servers = new Set(this.enabledServers().map(([id]) => id))
    this.onDemand = new Set([...(run?.apps ?? [])].filter((id) => servers.has(id)))
    this.off = run?.off ?? new Set()
  }

  /** Whether this connected app is listed as its two stand-ins. One with a tool so named is listed in full. */
  standsIn(app: string) {
    return this.onDemand.has(app) && this.clients.has(app) && !standIns(app, 0).some((t) => this.toolIndex.has(t.name))
  }

  /** What the runtime's tools/list shows. */
  listedTools() {
    const shown = new Set()
    return this.tools.flatMap((tool) => {
      const app = this.toolIndex.get(tool.name).clientId
      if (!this.standsIn(app)) return [tool]
      if (shown.has(app)) return []
      shown.add(app)
      return standIns(app, this.toolsOf(app).length)
    })
  }

  /** Whether the owner switched this listed tool off, under any name it has had. */
  isOff(listed: string) {
    return this.off.has(listed) || [...this.off].some((name) => this.canonicalName(name) === listed)
  }

  /** An on-demand app's tools, without the ones switched off. */
  toolsOf(app: string) {
    return this.tools.filter((t) => this.toolIndex.get(t.name).clientId === app && !this.isOff(t.name))
  }

  /** The call itself, or the one `<app>__call_tool` stands for: all that is judged, run or counted. */
  behind(name: any, args: any) {
    return (this.standsIn(parts(name).app) ? realCall(name, args) : null) ?? { name, args }
  }

  statusReport() {
    return {
      gateway: GATEWAY_INFO,
      manifest: MANIFEST_FILE,
      generatedAt: new Date().toISOString(),
      totalTools: this.tools.length,
      servers: this.allServers().map(([id]) => ({ id, ...(this.health.get(id) || { ok: false, error: 'not attempted' }) })),
    }
  }

  // `opts.timeoutMs`: a deadline for an unattended call (a chat's wait), so the transport
  // lets go of it; calls an agent makes pass none (a question can take hours).
  async callTool(asked: unknown, args, opts?, source: ToolSource = 'Gateway') {
    const { app, tool } = parts(asked)
    // Looking a tool up runs nothing of the app's, so it is not counted as a call.
    if (tool === FIND_TOOLS && this.standsIn(app)) {
      return { content: [{ type: 'text', text: JSON.stringify(findTools(app, this.toolsOf(app), args?.query)) }] }
    }
    ;({ name: asked, args } = this.behind(asked, args))
    const listed = this.canonicalName(asked)
    const target = this.toolIndex.get(listed)
    const startedAt = Date.now()
    let name = this.ownName(listed) ?? 'unknown'
    let countedDownstream = false
    let ok = false
    try {
      if (!target) throw new Error(retiredToolMessage(asked) || (typeof asked === 'string' ? `unknown tool: ${asked}${this.standsIn(parts(asked).app) ? `. ${parts(asked).app}__${FIND_TOOLS} has their names` : ''}` : 'unknown tool'))
      // Claude refuses these by name itself; through call_tool only this does.
      if (this.isOff(listed)) throw new Error(`${listed} is switched off in Settings → Connections › Claude tools`)
      const routed = this.routedCall(target.clientId, target.name, args)
      const builtin = this.health.get(routed ? routed.id : target.clientId)?.builtin === true
      const client = routed?.client ?? this.clients.get(target.clientId)
      // Totem's own tools count under their /mcp name, whichever way they were reached.
      if (builtin) name = BUILTIN_SERVERS[target.clientId].strip + target.name
      if (process.env[VOICE_RUN_ENV] === '1') {
        const refused = voiceRefusal({ name: listed, builtin, tool: this.targetTool(listed, args), args })
        if (refused) throw new Error(refused)
      }
      if (!client) throw new Error(`downstream "${target.clientId}" is not connected`)
      // The endpoint owns the count even if the reply never reaches the gateway.
      countedDownstream = client instanceof TotemSliceClient
      const result = await client.callTool(target.name, routed ? routed.args : args, opts)
      ok = !result?.isError && result?.structuredContent?.ok !== false
      return result
    } catch (error) {
      // A failed connection never reached the endpoint. A timeout or lost reply may have.
      const code = error?.cause?.code ?? error?.code
      if (error?.needsAuth || ['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
        countedDownstream = false
      }
      throw error
    } finally {
      if (!countedDownstream) this.recordTool?.(name, source, startedAt, ok)
    }
  }

  // The route that takes this call, if one matches every value it names and is
  // connected with the same tool. Its match keys are dropped from the arguments:
  // they named the target, which the route already is. With no live route the call
  // goes to the server itself, which may still reach the target its own way.
  routedCall(serverId, tool, args) {
    for (const [id, spec] of this.enabledServers()) {
      const route = serverRoute(id, spec)
      if (!route || route.for !== serverId) continue
      if (!Object.entries(route.match).every(([k, v]) => args?.[k] === v)) continue
      const client = this.clients.get(id)
      if (!client || !this.routeTools.get(id)?.has(tool)) {
        logErr(`route "${id}" is not connected; ${serverId}__${tool} goes to "${serverId}"`)
        return null
      }
      const rest = Object.fromEntries(Object.entries(args).filter(([k]) => !Object.hasOwn(route.match, k)))
      return { id, client, args: rest, tool: this.routeTools.get(id).get(tool) }
    }
    return null
  }

  /**
   * The descriptor of the tool a call with these arguments would reach: a route's own
   * when one takes it, else the listed one. A chat's wait checks this one is read-only
   * (chat/waits.ts), since a route's server may describe the same name differently. Its
   * name is the server's own (`ownName`), whatever name was asked for.
   */
  targetTool(asked: unknown, args) {
    const listed = this.canonicalName(asked)
    const target = this.toolIndex.get(listed)
    if (!target) return null
    const routed = this.routedCall(target.clientId, target.name, args)
    const tool = routed ? routed.tool : this.tools.find((t) => t.name === listed)
    return { ...tool, name: this.ownName(listed) }
  }

  // A client still connecting has answered nothing, so it gets no grace either.
  closeAll() {
    for (const c of this.clients.values()) c.close?.()
    for (const c of this.connecting) c.close?.('SIGKILL')
    for (const shared of this.sharedClients.values()) shared.close()
  }

  // --- runtime-facing MCP server (stdio) ---

  // Answers initialize and ping at once. tools/list waits for connectAll() up to
  // listMs, then answers with the servers ready; if more connect after that answer, one
  // notifications/tools/list_changed tells the runtime to list again. A tools/call waits
  // for connectAll() only when its tool is not listed yet or a route that might take it
  // is still connecting (callReady). So neither the runtime's handshake nor its tool list
  // waits on the slowest downstream.
  serve() {
    // A runtime that hangs up closes the pipe while the gateway may still write to it (a
    // list_changed due when the connects settle, a late reply). Writing then must not throw
    // EPIPE out of the process: a token refresh may still be finishing (settleRefreshes).
    process.stdout.on('error', (e: any) => { if (e?.code !== 'EPIPE') throw e })
    const out = (obj) => { if (process.stdout.writable) process.stdout.write(`${JSON.stringify(obj)}\n`) }
    const reply = (id, result) => out({ jsonrpc: '2.0', id, result })
    const fail = (id, code, message) => out({ jsonrpc: '2.0', id, error: { code, message } })
    let listed = -1          // how many tools the last answer to tools/list carried
    let announcing = false   // a list_changed is armed for when the connects finish
    const listTools = async () => {
      const ready = this.connectAll()
      if (!this.settled) {
        let timer
        await Promise.race([ready, new Promise((r) => { timer = setTimeout(r, this.timeouts.listMs); timer.unref?.() })])
        clearTimeout(timer)
      }
      const tools = this.listedTools()
      listed = tools.length
      if (!this.settled && !announcing) {
        announcing = true
        ready.then(() => {
          if (this.listedTools().length !== listed) out({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
        })
      }
      return tools
    }

    const rl = createInterface({ input: process.stdin })
    rl.on('line', async (line) => {
      const t = line.trim()
      if (!t) return
      let msg
      try { msg = JSON.parse(t) } catch { return }
      const { id, method, params } = msg
      // Notifications (no id) need no response.
      if (id == null) return

      try {
        if (method === 'initialize') {
          this.startRun(params?.clientInfo?.name)
          reply(id, {
            protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: true } },
            serverInfo: GATEWAY_INFO,
            instructions: [gatewayInstructions(), onDemandInstructions(this.onDemand)].filter(Boolean).join(' '),
          })
        } else if (method === 'ping') {
          reply(id, {})
        } else if (method === 'tools/list') {
          reply(id, { tools: await listTools() })
        } else if (method === 'tools/call') {
          const ready = this.connectAll()
          if (!this.callReady(params?.name, params?.arguments)) await ready
          try {
            const result = await this.callTool(params?.name, params?.arguments)
            reply(id, result)
          } catch (e) {
            // Surface tool failures as an MCP tool error, not a protocol error,
            // so the model sees the message and can react.
            reply(id, { isError: true, content: [{ type: 'text', text: `Gateway: ${e.message || e}` }] })
          }
        } else {
          fail(id, -32601, `method not found: ${method}`)
        }
      } catch (e) {
        fail(id, -32603, e.message || String(e))
      }
    })
  }
}

// ---------------------------------------------------------------------------

export async function loadManifest() {
  try { return JSON.parse(await readFile(MANIFEST_FILE, 'utf8')) }
  catch { return { servers: {} } }
}

async function main() {
  const statusMode = process.argv.includes('--status')
  const manifest = await loadManifest()
  const usageFile = toolUsageFile(HERE, process.env.TOOL_USAGE_LOG || parseEnvFile(join(HERE, '.env'))['TOOL_USAGE_LOG'])
  const usage = toolRecorder(usageFile, error => logErr('tool usage log failed', error))
  const gateway = new Gateway(manifest, { recordTool: usage.record })
  // Before connecting: a runtime that gives up on us mid-connect must still take
  // every downstream child down with it.
  // A token refresh still in flight finishes and saves first (see refreshToken).
  const shutdown = () => { gateway.closeAll(); Promise.all([settleRefreshes(), usage.flush()]).then(() => process.exit(0)) }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  if (statusMode) {
    await gateway.connectAll()
    process.stdout.write(`${JSON.stringify(gateway.statusReport(), null, 2)}\n`)
    gateway.closeAll()
    await settleRefreshes()
    process.exit(0)
  }

  gateway.serve()
  process.stdin.on('close', shutdown)
  await gateway.connectAll()
  logErr(`serving ${gateway.tools.length} tools from ${gateway.clients.size}/${gateway.allServers().length} servers`)
}

// Only serve when run as a script. bridge.ts imports Gateway to expose the same
// downstreams over its own /mcp endpoint, and an import must not seize stdio.
if (isEntry(import.meta.url)) main().catch((e) => { logErr('fatal:', e.message || e); process.exit(1) })
