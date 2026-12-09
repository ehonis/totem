// home/client.ts — the one way Totem talks to Home Assistant (docs/home.md).
//
// REST for states, service calls and the automation/script config API, and one
// shared WebSocket for everything else: events, the area/device/entity
// registries, and the admin's commands (home/admin.ts: registry writes,
// assist_pipeline/*, backup/*), which reach it through `command()`. A command
// that answers with events on its own id (assist_pipeline/run, the voice test in
// home/voice-test.ts) goes through `stream()`, and the audio it takes through
// that stream's `sendBinary`.
//
// HA_URL and HA_TOKEN are read on every call, so saving them in Settings →
// Connections applies without a restart; a changed URL or token drops the socket
// and the next call opens a new one. The token never leaves this module: not in
// an error, a log line, a source-health record or a response (docs/home-design.md
// invariant 2). Every message that can carry text from HA or the network goes
// through `scrub`.
//
// `fetch` and `WebSocket` are injected (browser-style WebSocket: addEventListener,
// send, close), so tests run against home/testing/fake-ha.ts.
import { createHash } from 'node:crypto'
import { redactTokens } from '../chat/redact.ts'
import { isSourceFault, recorder, tracker } from '../sources/track.ts'

export const HOME_SOURCE = 'home-assistant'
const DEFAULT_TIMEOUT_MS = 15_000
const AUTH_TIMEOUT_MS = 10_000
const PING_EVERY_MS = 30_000
const BACKOFF = Object.freeze({ min: 1_000, max: 60_000 })
// A token HA refused is not sent again until it changes or the owner retries:
// HA's ip_ban counts failed logins, and a reconnect loop would earn a ban.
const REFUSED_RETRY_MS = 30 * 60_000

export class HomeError extends Error {
  declare status: number
  declare code: string | null
  declare upstreamStatus: number | null
  declare body?: unknown
  declare translationKey: string | null
  constructor(message, { status = 502, code = null, upstreamStatus = null, translationKey = null }: { status?: number; code?: string | null; upstreamStatus?: number | null; translationKey?: string | null } = {}) {
    super(message)
    this.name = 'HomeError'
    this.status = status
    this.code = code
    this.upstreamStatus = upstreamStatus
    this.translationKey = translationKey
  }
}

const trimUrl = (value) => String(value || '').trim().replace(/\/+$/, '')

/** Text from HA or the network, safe to show: never a token (one or a list), never a token shape. */
export function scrubWith(secrets, text) {
  let out = String(text ?? '')
  for (const secret of Array.isArray(secrets) ? secrets : [secrets]) if (secret) out = out.split(secret).join('[redacted]')
  out = redactTokens(out).replace(/\s+/g, ' ').trim()
  return out.length > 300 ? `${out.slice(0, 300)}…` : out
}

function messageOf(body) {
  if (body && typeof body === 'object') {
    if (typeof body.message === 'string') return body.message
    if (typeof body.error === 'string') return body.error
    if (typeof body.error?.message === 'string') return body.error.message
  }
  return typeof body === 'string' ? body : ''
}

const READY = 1 // WebSocket.OPEN

export interface HomeClientOptions {
  url?: () => string | undefined
  token?: () => string | undefined
  fetch?: typeof globalThis.fetch
  WebSocket?: any
  runs?: any
  log?: (msg: string) => void
  backoff?: { min: number; max: number }
  pingEveryMs?: number
  timeoutMs?: number
  setTimer?: (fn: () => void, ms: number) => any
  clearTimer?: (timer: any) => void
}

/** A command's answer promise, carrying the command id it was sent with. */
type Sent = Promise<any> & { id?: number }

export function createHomeClient({
  url = () => process.env.HA_URL,
  token = () => process.env.HA_TOKEN,
  fetch: fetchImpl = globalThis.fetch,
  WebSocket: WebSocketImpl = globalThis.WebSocket,
  runs = null,
  log = () => {},
  backoff = BACKOFF,
  pingEveryMs = PING_EVERY_MS,
  timeoutMs: defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}: HomeClientOptions = {}) {
  const config = () => ({ base: trimUrl(url()), secret: String(token() || '').trim() })
  // Every token this client has sent, newest last (a few): an answer, an error or a
  // late reply can carry the token it was sent with after the setting has changed.
  const sent = []
  const remember = (secret) => {
    if (!secret || sent.includes(secret)) return
    sent.push(secret)
    if (sent.length > 4) sent.shift()
  }
  const scrub = (text) => scrubWith([config().secret, ...sent], text)
  const track = tracker(runs)
  const record = recorder(runs)

  function configured() {
    const { base, secret } = config()
    return Boolean(base && secret)
  }

  /** Changes when the URL or token does, without holding either. */
  function fingerprint() {
    const { base, secret } = config()
    return createHash('sha256').update(`${base}\n${secret}`).digest('hex').slice(0, 16)
  }

  /** Where HA is, for display (no credentials in it). */
  function baseUrl() {
    const { base } = config()
    try {
      const u = new URL(base)
      u.username = ''
      u.password = ''
      u.search = ''
      u.hash = ''
      return trimUrl(u.toString())
    } catch {
      return null
    }
  }

  function parsedBase() {
    const { base, secret } = config()
    if (!base || !secret) throw new HomeError('Home Assistant is not set up', { status: 409, code: 'not_configured' })
    let u
    try { u = new URL(base) } catch { u = null }
    if (!u || !/^https?:$/.test(u.protocol)) throw new HomeError('HA_URL is not a valid http(s) URL', { status: 409, code: 'bad_url' })
    return { u, base: trimUrl(`${u.origin}${u.pathname}`), secret }
  }

  // ---- failures, for source health -----------------------------------------

  /** A failed call is one failed run, when it is the source's fault (not a bad request). */
  function noteFailure(error) {
    if (!isSourceFault(error)) return
    record({ source: HOME_SOURCE, ok: false, error: scrub(error?.message || String(error)) })
  }

  // ---- REST ----------------------------------------------------------------

  async function rest(method, path, { json, timeoutMs = defaultTimeoutMs }: { json?: unknown; timeoutMs?: number } = {}) {
    try {
      return await restOnce(method, path, { json, timeoutMs })
    } catch (error) {
      noteFailure(error)
      throw error
    }
  }

  async function restOnce(method, path, { json, timeoutMs }) {
    const { base, secret } = parsedBase()
    const fp = fingerprint()
    // A token HA refused is not sent again, here as on the socket (ip_ban counts every refusal).
    if (refused && refused.fingerprint === fp && Date.now() - refused.at < REFUSED_RETRY_MS) {
      throw new HomeError(`${refused.message}. Not sent again until the token changes; Retry sends it once.`, { status: 502, upstreamStatus: 401, code: 'bad_token' })
    }
    remember(secret)
    const headers = { authorization: `Bearer ${secret}`, accept: 'application/json' }
    let body
    if (json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(json)
    }
    let response
    try {
      response = await fetchImpl(`${base}${path}`, { method, headers, body, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError'
      throw new HomeError(timedOut ? 'Home Assistant did not answer in time' : `Home Assistant is unreachable (${scrub(err?.cause?.code || err?.message)})`, {
        status: 502, code: timedOut ? 'timeout' : 'unreachable',
      })
    }
    const text = await response.text()
    let parsed = null
    let isJson = true
    if (text.trim()) {
      try { parsed = JSON.parse(text) } catch { parsed = text; isJson = false }
    }
    if (response.status === 401 && fp === fingerprint()) {
      refused = { fingerprint: fp, at: Date.now(), message: 'Home Assistant refused the token' }
      lastError = refused.message
    }
    // Every answer Totem uses is JSON; anything else (a proxy's page, a captive portal) is not HA.
    if (response.ok && !isJson) throw new HomeError('Home Assistant answered with something that is not JSON', { status: 502, code: 'not_json' })
    if (!response.ok) {
      const detail = scrub(messageOf(parsed) || text)
      const s = response.status
      const what = s === 401 ? 'Home Assistant refused the token' : s === 404 ? 'Not found in Home Assistant' : `Home Assistant answered ${s}`
      // 401/403 is the connection's problem (502 to our caller); 400/404 is the request's.
      const status = s === 401 || s === 403 ? 502 : s === 404 ? 404 : s >= 500 ? 502 : 400
      const error = new HomeError(detail && s !== 401 ? `${what}: ${detail}` : what, {
        status, upstreamStatus: s, code: s === 401 ? 'bad_token' : s === 404 ? 'not_found' : null,
      })
      // A refused request's own answer (a config flow's `{ errors }`), for the caller to read.
      if (s === 400 && parsed && typeof parsed === 'object') error.body = parsed
      throw error
    }
    return parsed
  }

  /**
   * A file HA serves (a TTS answer, a media-source file), as bytes. Only a path on
   * HA itself: the caller passes `/api/tts_proxy/…` or `/media/…`, never a full URL,
   * so the token goes nowhere else. Over `maxBytes` is an error, not a cut-off file.
   */
  async function fetchMedia(path, { maxBytes = 16 * 1024 * 1024, timeoutMs = 30_000 } = {}) {
    // A dot segment would be resolved away by the URL parser, onto another HA path.
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\s\\]/.test(path) || /(^|\/)\.{1,2}(\/|\?|$)/.test(path)) {
      throw new HomeError('bad media path', { status: 400, code: 'bad_request' })
    }
    try {
      const { base, secret } = parsedBase()
      // A token HA refused is not sent again here either (ip_ban counts every refusal).
      if (refused && refused.fingerprint === fingerprint() && Date.now() - refused.at < REFUSED_RETRY_MS) {
        throw new HomeError(`${refused.message}. Not sent again until the token changes; Retry sends it once.`, { status: 502, upstreamStatus: 401, code: 'bad_token' })
      }
      remember(secret)
      let response
      try {
        response = await fetchImpl(`${base}${path}`, { method: 'GET', headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
      } catch (err) {
        const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError'
        throw new HomeError(timedOut ? 'Home Assistant did not answer in time' : `Home Assistant is unreachable (${scrub(err?.cause?.code || err?.message)})`, { status: 502, code: timedOut ? 'timeout' : 'unreachable' })
      }
      if (!response.ok) {
        await response.body?.cancel?.().catch?.(() => {})
        throw new HomeError(response.status === 404 ? 'Not found in Home Assistant' : `Home Assistant answered ${response.status}`, { status: response.status === 404 ? 404 : 502, upstreamStatus: response.status })
      }
      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel?.().catch?.(() => {})
        throw new HomeError('The file from Home Assistant is too large', { status: 502, code: 'too_large' })
      }
      const chunks = []
      let size = 0
      for await (const chunk of response.body || []) {
        size += chunk.byteLength
        if (size > maxBytes) throw new HomeError('The file from Home Assistant is too large', { status: 502, code: 'too_large' })
        chunks.push(Buffer.from(chunk))
      }
      return { bytes: Buffer.concat(chunks), type: String(response.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim() }
    } catch (error) {
      noteFailure(error)
      throw error
    }
  }

  const segment = (value, what) => {
    const v = String(value ?? '')
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(v) || v === '.' || v === '..') throw new HomeError(`bad ${what}`, { status: 400, code: 'bad_request' })
    return encodeURIComponent(v)
  }

  const states = () => rest('GET', '/api/states')
  const haConfig = () => rest('GET', '/api/config')
  /** One service call. `data` already holds the target fields (entity_id, area_id, device_id). */
  const callService = async (domain, service, data = {}, { timeoutMs }: { timeoutMs?: number } = {}) => rest('POST', `/api/services/${segment(domain, 'domain')}/${segment(service, 'service')}`, { json: data, ...(timeoutMs ? { timeoutMs } : {}) })
  const automationConfig = {
    get: async (id) => rest('GET', `/api/config/automation/config/${segment(id, 'automation id')}`),
    put: async (id, cfg) => rest('POST', `/api/config/automation/config/${segment(id, 'automation id')}`, { json: cfg }),
    delete: async (id) => rest('DELETE', `/api/config/automation/config/${segment(id, 'automation id')}`),
  }

  // ---- WebSocket -----------------------------------------------------------

  let socket = null           // the open, authenticated socket
  let socketFp = null         // the config it was opened with
  let connecting = null       // the connect in flight
  let nextId = 1
  const pending = new Map()   // id -> { resolve, reject, timer }
  const subs = new Map()      // local key -> { eventType, handler, remoteId }
  const streams = new Map()   // command id -> { onEvent, onClose, socket } (stream())
  let subKey = 0
  let lastHeardAt = 0         // when the socket last delivered anything (a pong, an event, a result)
  let haVersion = null
  let lastError = null
  let refused = null          // { fingerprint, at, message }
  let wanted = false          // reconnect after a drop (set by connect, cleared by close)
  let attempts = 0
  let retryTimer = null
  let pingTimer = null
  let everConnected = false
  const listeners = new Set<(event: any) => void>()

  const emit = (type, detail = {}) => {
    for (const fn of listeners) {
      try { fn({ type, ...detail }) } catch (e) { log(`home client listener failed: ${scrub(e?.message || e)}`) }
    }
  }
  /** `fn({ type })`: connected, reconnected, disconnected. Returns an unsubscribe. */
  function on(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  function wsUrl() {
    const { u, base } = parsedBase()
    const ws = new URL(`${base}/api/websocket`)
    ws.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
    return ws.toString()
  }

  function failPending(error) {
    for (const [id, p] of pending) {
      clearTimer(p.timer)
      pending.delete(id)
      p.reject(error)
    }
  }

  function stopPing() {
    if (pingTimer) clearTimer(pingTimer)
    pingTimer = null
  }

  function startPing() {
    stopPing()
    if (!pingEveryMs) return
    pingTimer = setTimer(async () => {
      pingTimer = null
      if (!socket) return
      try {
        await send({ type: 'ping' }, { timeoutMs: Math.min(10_000, pingEveryMs) })
        startPing()
      } catch {
        // No pong: the connection is dead even if the socket has not noticed.
        drop(new HomeError('Home Assistant stopped answering', { code: 'timeout' }))
      }
    }, pingEveryMs)
    pingTimer?.unref?.()
  }

  /** The socket is gone (closed by HA, the network, a dead ping, or a new config). */
  function drop(error, { reconnect = true } = {}) {
    const was = socket
    socket = null
    socketFp = null
    stopPing()
    for (const sub of subs.values()) sub.remoteId = null
    const lost = error || new HomeError('Home Assistant connection closed', { code: 'closed' })
    // A stream's events and binary handler lived on that socket: it is over.
    for (const [id, st] of [...streams]) {
      streams.delete(id)
      try { st.onClose?.(lost) } catch (e) { log(`home stream close handler failed: ${scrub(e?.message || e)}`) }
    }
    failPending(lost)
    if (was) {
      try { was.close() } catch {}
      lastError = error ? scrub(error.message) : 'Connection closed'
      emit('disconnected', { error: lastError })
    }
    if (reconnect && wanted) scheduleReconnect()
  }

  function scheduleReconnect() {
    if (retryTimer || !wanted || !configured()) return
    if (refused && refused.fingerprint === fingerprint()) return
    const delay = Math.min(backoff.max, backoff.min * 2 ** Math.min(attempts, 16))
    attempts += 1
    retryTimer = setTimer(() => {
      retryTimer = null
      connect({ force: true }).catch(() => {}) // a failure schedules the next try itself
    }, delay)
    retryTimer?.unref?.()
  }

  function handleMessage(raw) {
    lastHeardAt = Date.now()
    let msgs
    try { msgs = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')) } catch { return }
    for (const msg of Array.isArray(msgs) ? msgs : [msgs]) {
      if (!msg || typeof msg !== 'object') continue
      if (msg.type === 'event') {
        const st = streams.get(msg.id)
        if (st) {
          try { st.onEvent?.(msg.event) } catch (e) { log(`home stream handler failed: ${scrub(e?.message || e)}`) }
          continue
        }
        for (const sub of subs.values()) {
          if (sub.remoteId !== msg.id) continue
          try { sub.handler(msg.event) } catch (e) { log(`home event handler failed: ${scrub(e?.message || e)}`) }
        }
        continue
      }
      const p = pending.get(msg.id)
      if (!p) continue
      pending.delete(msg.id)
      clearTimer(p.timer)
      if (msg.type === 'pong') p.resolve(null)
      else if (msg.type === 'result' && msg.success) p.resolve(msg.result ?? null)
      else {
        const code = msg.error?.code || null
        const detail = scrub(msg.error?.message || 'command failed')
        // HA's own command errors are snake_case; an Assist pipeline's refusals are kebab-case
        // (pipeline-not-found, wake-engine-missing, tts-not-supported): the request's problem,
        // not HA's health, so they never count against the source.
        const pipelineRefusal = typeof code === 'string' && /^[a-z]+(-[a-z]+)+$/.test(code)
        const status = code === 'not_found' ? 404 : code === 'unauthorized' ? 403 : code === 'invalid_format' || code === 'invalid_info' || code === 'not_supported' || code === 'unknown_command' || pipelineRefusal ? 400 : code === 'home_assistant_error' ? 400 : 502
        const translationKey = typeof msg.error?.translation_key === 'string' ? msg.error.translation_key.slice(0, 80) : null
        p.reject(new HomeError(`Home Assistant: ${detail}`, { status, code, translationKey }))
      }
    }
  }

  function send(message, { timeoutMs = defaultTimeoutMs } = {}): Sent {
    if (!socket || socket.readyState !== READY) return Promise.reject(new HomeError('Home Assistant is not connected', { code: 'not_connected' }))
    const id = nextId++
    const promise: Sent = new Promise((resolve, reject) => {
      const timer = setTimer(() => {
        pending.delete(id)
        reject(new HomeError('Home Assistant did not answer in time', { code: 'timeout' }))
      }, timeoutMs)
      timer?.unref?.()
      pending.set(id, { resolve, reject, timer })
      try {
        socket.send(JSON.stringify({ ...message, id }))
      } catch (e) {
        pending.delete(id)
        clearTimer(timer)
        reject(new HomeError(`Home Assistant send failed (${scrub(e?.message || e)})`, { code: 'closed' }))
      }
    })
    promise.id = id
    return promise
  }

  /** Subscribe one kept subscription on the current socket. */
  async function subscribeRemote(sub) {
    const p = send({ type: 'subscribe_events', ...(sub.eventType ? { event_type: sub.eventType } : {}) })
    sub.remoteId = p.id ?? null
    try { await p } catch (e) { sub.remoteId = null; throw e }
  }

  /** Open the socket and authenticate; one attempt, as one source-health run. */
  function openOnce() {
    const fp = fingerprint()
    const { secret } = config()
    const target = wsUrl()
    remember(secret)
    return new Promise<void>((resolve, reject) => {
      let ws
      try { ws = new WebSocketImpl(target) } catch (e) {
        return reject(new HomeError(`Home Assistant is unreachable (${scrub(e?.message || e)})`, { code: 'unreachable' }))
      }
      let settled = false
      const timer = setTimer(() => fail(new HomeError('Home Assistant did not finish the handshake in time', { code: 'timeout' })), AUTH_TIMEOUT_MS)
      timer?.unref?.()
      const fail = (error) => {
        if (settled) return
        settled = true
        clearTimer(timer)
        try { ws.close() } catch {}
        reject(error)
      }
      ws.addEventListener('error', (ev) => fail(new HomeError(`Home Assistant is unreachable (${scrub(ev?.error?.cause?.code || ev?.error?.message || ev?.message || 'socket error')})`, { code: 'unreachable' })))
      ws.addEventListener('close', () => {
        if (!settled) return fail(new HomeError('Home Assistant closed the connection during the handshake', { code: 'closed' }))
        if (socket === ws) drop(new HomeError('Home Assistant closed the connection', { code: 'closed' }))
      })
      ws.addEventListener('message', (ev) => {
        if (settled) return handleMessage(ev.data)
        let msg
        try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')) } catch { return }
        if (msg?.type === 'auth_required') {
          try { ws.send(JSON.stringify({ type: 'auth', access_token: secret })) } catch (e) { fail(new HomeError(`Home Assistant send failed (${scrub(e?.message || e)})`, { code: 'closed' })) }
        } else if (msg?.type === 'auth_ok') {
          settled = true
          clearTimer(timer)
          socket = ws
          socketFp = fp
          haVersion = typeof msg.ha_version === 'string' ? msg.ha_version : haVersion
          resolve()
        } else if (msg?.type === 'auth_invalid') {
          const detail = scrub(msg.message || '')
          refused = { fingerprint: fp, at: Date.now(), message: 'Home Assistant refused the token' + (detail ? ` (${detail})` : '') }
          fail(new HomeError(refused.message, { status: 502, upstreamStatus: 401, code: 'bad_token' }))
        }
      })
    })
  }

  async function resubscribe() {
    for (const sub of subs.values()) await subscribeRemote(sub)
  }

  /**
   * Connected and authenticated, opening the socket if needed. Reconnects after
   * drops from here on. While a retry is scheduled a call fails at once rather than
   * dialling again, so a burst of requests cannot defeat the backoff; `force` dials now.
   */
  async function connect({ force = false } = {}) {
    if (!configured()) throw new HomeError('Home Assistant is not set up', { status: 409, code: 'not_configured' })
    wanted = true
    if (socket && socketFp !== fingerprint()) drop(null, { reconnect: false }) // settings changed
    if (socket) return
    if (connecting) return connecting
    if (retryTimer && !force) throw new HomeError(lastError ? `Home Assistant is not connected: ${lastError}` : 'Home Assistant is not connected', { code: 'not_connected' })
    if (retryTimer) { clearTimer(retryTimer); retryTimer = null }
    const fp = fingerprint()
    if (refused && refused.fingerprint === fp && Date.now() - refused.at < REFUSED_RETRY_MS) {
      lastError = `${refused.message}. Not sent again until the token changes; Retry sends it once.`
      throw new HomeError(lastError, { status: 502, upstreamStatus: 401, code: 'bad_token' })
    }
    connecting = (async () => {
      try {
        await track(HOME_SOURCE, async () => {
          await openOnce()
          await resubscribe()
        }, { rows: () => null })
        // Closed, or the URL or token changed, while the handshake ran: this socket
        // was opened with what is no longer the setting, so it is not kept.
        if (!wanted || !configured() || socketFp !== fingerprint()) {
          drop(null, { reconnect: false })
          throw new HomeError(configured() ? 'Home Assistant settings changed while connecting' : 'Home Assistant is not set up', {
            status: configured() ? 502 : 409, code: configured() ? 'closed' : 'not_configured',
          })
        }
        attempts = 0
        lastError = null
        refused = null
        startPing()
        emit(everConnected ? 'reconnected' : 'connected', { haVersion })
        everConnected = true
      } catch (error) {
        const e = error instanceof HomeError ? error : new HomeError(scrub(error?.message || error))
        lastError = scrub(e.message)
        if (socket) drop(e, { reconnect: false })
        scheduleReconnect()
        throw e
      } finally {
        connecting = null
      }
    })()
    return connecting
  }

  /** One WebSocket command (`type` plus fields). Opens the socket if needed. */
  async function command(type, payload = {}, { timeoutMs }: { timeoutMs?: number } = {}) {
    try {
      await connect()
      return await send({ ...payload, type }, { timeoutMs })
    } catch (error) {
      noteFailure(error)
      throw error
    }
  }

  /**
   * A command HA answers with events on the command's own id until it is done
   * (`assist_pipeline/run`). `onEvent(event)` gets each one; `onClose(error)` is
   * called once if the socket goes before `close()`. `result` is HA's result
   * message (it may come first or last; a failed one ends the stream).
   * `sendBinary(bytes)` writes one binary frame on the socket the stream runs on,
   * and refuses once that socket is gone (a binary handler id is per socket).
   */
  async function stream(type, payload = {}, { onEvent, onClose, timeoutMs }: { onEvent?: (event: any) => void; onClose?: (error: any) => void; timeoutMs?: number } = {}) {
    try {
      await connect()
    } catch (error) {
      noteFailure(error)
      throw error
    }
    const live = socket
    const p = send({ ...payload, type }, { timeoutMs })
    if (!p.id) throw await p.then(() => new HomeError('Home Assistant is not connected', { code: 'not_connected' }), (e) => e)
    const id = p.id
    streams.set(id, { onEvent, onClose, socket: live })
    let closed = false
    const close = async ({ unsubscribe = true } = {}) => {
      if (closed) return
      closed = true
      const was = streams.get(id)
      streams.delete(id)
      // HA ends a run when its subscription is cancelled; a finished one says not_found.
      if (unsubscribe && was && socket === was.socket) await send({ type: 'unsubscribe_events', subscription: id }, { timeoutMs: 5_000 }).catch(() => {})
    }
    const result = p.catch((error) => {
      if (streams.get(id)) streams.delete(id)
      closed = true
      noteFailure(error)
      throw error
    })
    result.catch(() => {})
    function sendBinary(bytes) {
      const st = streams.get(id)
      if (!st || socket !== st.socket || socket.readyState !== READY) return false
      try { socket.send(bytes); return true } catch { return false }
    }
    return { id, result, close, sendBinary }
  }

  /**
   * Subscribe to HA events (`eventType` null for all). The subscription is kept
   * and made again after every reconnect. Returns an unsubscribe.
   */
  async function subscribe(eventType, handler) {
    const key = ++subKey
    const sub = { eventType: eventType || null, handler, remoteId: null }
    subs.set(key, sub)
    try {
      await connect()
    } catch (error) {
      // Kept: the next connect subscribes it.
      noteFailure(error)
    }
    if (sub.remoteId === null && socket && subs.has(key)) {
      const live = socket
      try {
        await subscribeRemote(sub)
      } catch (error) {
        // Refused on a socket that is otherwise up: nothing would ever subscribe it again
        // (only a reconnect does), so its events would be lost in silence. Drop the socket;
        // the reconnect resubscribes everything and says `reconnected`.
        noteFailure(error)
        if (socket === live) drop(error instanceof HomeError ? error : new HomeError(scrub(error?.message || error)))
      }
    }
    return async () => {
      subs.delete(key)
      if (sub.remoteId !== null && socket) {
        await send({ type: 'unsubscribe_events', subscription: sub.remoteId }).catch(() => {})
      }
    }
  }

  /** Forget a refused token and try again now (a settings save, or Retry). */
  function reset() {
    refused = null
    attempts = 0
    if (retryTimer) { clearTimer(retryTimer); retryTimer = null }
    if (socket) drop(null, { reconnect: false })
    lastError = null
  }

  /** Stop: close the socket and stop reconnecting. Subscriptions are kept for a later connect. */
  function close() {
    wanted = false
    if (retryTimer) { clearTimer(retryTimer); retryTimer = null }
    drop(new HomeError('Home Assistant connection closed', { code: 'closed' }), { reconnect: false })
  }

  function status() {
    const isConfigured = configured()
    const connected = Boolean(isConfigured && socket && socketFp === fingerprint())
    return {
      configured: isConfigured,
      connected,
      // Connected, but nothing (not even a pong) for longer than a ping and its timeout:
      // the socket may be dead without knowing it, so events may be missing.
      stale: Boolean(connected && pingEveryMs && Date.now() - lastHeardAt > pingEveryMs + Math.min(10_000, pingEveryMs)),
      haVersion: haVersion || null,
      error: connected ? null : (lastError ? scrub(lastError) : null),
    }
  }

  return {
    configured, baseUrl, fingerprint, status, on,
    connect, command, subscribe, stream, reset, close,
    rest, states, haConfig, callService, automationConfig, fetchMedia,
    scrub,
  }
}
