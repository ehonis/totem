// home/voice-test-http.ts — the Voice test's routes (home/voice-test.ts, docs/home.md
// § Voice test). Behind the /api/* auth gate, like the rest of /api/home; 404 while
// Home Assistant is not set up.
//
//   GET  /api/home/voice-test               { sampleRate, pipelines, defaultPipeline, agents, speaker }
//   GET  /api/home/voice-test/audio/:id     an answer's audio, fetched from HA by Totem
//   GET  /api/home/voice-test/noise         the brown-noise loop, from HA's media
//   POST /api/home/voice-test/speaker       { audioId }: play it on the nightstand speaker
//
// And one WebSocket per open overlay, at /api/home/voice-test/ws:
//
//   browser → bridge   text    { t: 'start', id, pipeline, mode: 'ptt'|'vad'|'wake', conversationId? }
//                              { t: 'end' }       push-to-talk let go: no more audio
//                              { t: 'cancel' }
//                      binary  16 kHz mono s16le PCM, for the run in progress
//   bridge → browser   text    { t: 'ready', run, reason?, code? }        whether starts are taken
//                              { t: 'started', id, pipeline: { id, name }, vad }
//                              { t: 'event', id, event: { type, at, data } }   home/voice-test.ts publicEvent
//                              { t: 'done', id, summary }                      home/voice-test.ts timeline
//                              { t: 'error', id, message, code? }
//   `id` is the overlay's own id for the turn, echoed so a stopped run's last word never
//   lands on the next turn.
//
// SIGN-IN. Opening the socket takes what every /api/home route takes: a signed-in session
// (cookie, from this host: upgradeOriginAllowed) or the bearer in the subprotocol list.
// STARTING A RUN takes more: a session or the approval code (`totem.approval.<b64>`, as the
// chat browser's driving does), never the bearer alone. Assist acts on whatever HA exposes
// to it, which can be more than Totem's allowlist lets through (a lock, a cover, a
// thermostat), so the bearer every agent holds must not be able to speak to it. A cookie
// session is checked again on every message, so signing out ends it.
import { WebSocketServer } from 'ws'
import { protocolsAuthorized } from '../terminal/ws.ts'
import { approvalFromProtocols } from '../browser/socket.ts'
import { readJson } from '../dev/http.ts'
import type { IncomingMessage } from 'node:http'

export const VOICE_TEST_WS_PATH = '/api/home/voice-test/ws'
export const VOICE_TEST_SUBPROTOCOL = 'totem.voicetest.v1'
const HEARTBEAT_MS = 30_000
const AUDIO_ID = /^[0-9a-f-]{36}$/
const RUN_ID = /^[A-Za-z0-9-]{1,64}$/
const NEEDS_OWNER = 'The voice test speaks to Home Assistant as you, so it needs a signed-in session or the approval code.'
const MAX_HELD_BYTES = 16_000 * 2 * 5 // five seconds of speech

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const send = (res, status, body) => { res.writeHead(status, JSON_TYPE); res.end(JSON.stringify(body)) }

export function createVoiceTestHttpHandler({ voiceTest, configured, context = () => ({ channel: 'web' }), log = () => {} }: { voiceTest: any; configured: () => boolean; context?: (req: any) => Record<string, any>; log?: (...args: any[]) => void }) {
  return async function voiceTestHttp(req, res, url, path) {
    if (path !== '/api/home/voice-test' && !path.startsWith('/api/home/voice-test/')) return false
    if (!configured()) { send(res, 404, { error: 'Home Assistant is not set up' }); return true }
    const fail = (e) => {
      const status = Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 ? e.status : 500
      if (status === 500) log('home voice test failed', path, e?.message || e)
      send(res, status, { error: status === 500 ? 'internal error' : (e?.message || 'failed'), ...(e?.code ? { code: e.code } : {}) })
      return true
    }
    const bytes = (got, cache) => {
      res.writeHead(200, { 'content-type': got.type, 'content-length': String(got.bytes.length), 'cache-control': cache, 'x-content-type-options': 'nosniff' })
      res.end(req.method === 'HEAD' ? undefined : got.bytes)
      return true
    }
    try {
      if (req.method === 'GET' && path === '/api/home/voice-test') { send(res, 200, await voiceTest.info()); return true }
      const audio = /^\/api\/home\/voice-test\/audio\/([^/]+)$/.exec(path)
      if ((req.method === 'GET' || req.method === 'HEAD') && audio) {
        if (!AUDIO_ID.test(audio[1])) { send(res, 404, { error: 'not found' }); return true }
        return bytes(await voiceTest.audio(audio[1]), 'private, no-store')
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && path === '/api/home/voice-test/noise') return bytes(await voiceTest.noise(), 'private, max-age=3600')
      if (req.method === 'POST' && path === '/api/home/voice-test/speaker') {
        const { body, invalid, tooLarge } = await readJson(req, 4 * 1024)
        if (invalid || tooLarge || !body || typeof body !== 'object' || !AUDIO_ID.test(String(body.audioId || ''))) { send(res, 400, { error: 'audioId is required' }); return true }
        send(res, 200, await voiceTest.playOnSpeaker(body.audioId, context(req)))
        return true
      }
    } catch (e) {
      return fail(e)
    }
    send(res, 404, { error: 'not found' })
    return true
  }
}

/**
 * @param {import('node:http').Server} server
 * @param {object} o
 * @param {object} o.voiceTest           home/voice-test.ts
 * @param {() => boolean} o.configured   HA is set up
 * @param {string} o.secret              BRIDGE_SECRET, for the bearer subprotocol
 * @param {(req) => boolean} o.authorize a signed-in, same-origin upgrade
 * @param {(req, code: string) => Promise<true | { message, code }>} o.approve  starting a run
 */
export function attachVoiceTestSocket(server, { voiceTest, configured, secret, authorize, approve, path = VOICE_TEST_WS_PATH, heartbeatMs = HEARTBEAT_MS, log = () => {} }: { voiceTest: any; configured: () => boolean; secret: string; authorize?: ((req: IncomingMessage) => boolean) | null; approve?: (req: IncomingMessage, code: string) => Promise<true | { message: string; code?: string }>; path?: string; heartbeatMs?: number; log?: (...args: any[]) => void }) {
  const wss = new WebSocketServer({ noServer: true, handleProtocols: () => VOICE_TEST_SUBPROTOCOL, maxPayload: 64 * 1024 })

  server.on('upgrade', (req, socket, head) => {
    if ((req.url || '').split('?')[0] !== path) return
    const refuse = (status, text) => { socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy() }
    const viaBearer = protocolsAuthorized(req.headers['sec-websocket-protocol'], secret)
    if (!viaBearer && !authorize(req)) {
      log('home voice test ws: rejected unauthorized upgrade')
      return refuse(401, 'Unauthorized')
    }
    if (!configured()) return refuse(404, 'Not Found')
    req.voiceRecheck = !viaBearer
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })

  wss.on('connection', async (ws, req) => {
    ws.on('error', (e) => { log(`home voice test ws: ${e?.message || e}`); ws.terminate() })
    const stillSignedIn = () => !req.voiceRecheck || authorize(req)
    const code = approvalFromProtocols(req.headers['sec-websocket-protocol'])
    const sendJson = (m) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)) }
    // Whether this socket may run the pipeline: a session or the approval code, asked again
    // at every start (the session can end, the code can be replaced).
    const mayRun = async () => {
      const verdict = await approve(req, code).catch((e) => ({ message: String(e?.message || e), code: e?.code }))
      return verdict === true ? { run: true } : { run: false, reason: verdict?.message || NEEDS_OWNER, code: verdict?.code || 'APPROVAL_NEEDS_OWNER' }
    }
    let run = null
    let starting = false
    // What came while a run was starting (the overlay sends audio as soon as he talks):
    // handed to the run once it exists, in order. Bounded, like the run's own buffer.
    let held = []
    let heldBytes = 0
    let endHeld = false
    let cancelHeld = false

    ws.isAlive = true
    ws.on('pong', () => { ws.isAlive = true })
    ws.recheck = () => { if (!stillSignedIn()) ws.close(4401, 'session ended') }
    ws.on('close', () => { run?.cancel(); run = null })

    ws.on('message', async (data, isBinary) => {
      if (!stillSignedIn()) return ws.close(4401, 'session ended')
      if (isBinary) {
        if (run && !run.finished) run.audio(data)
        else if (starting && heldBytes + data.length <= MAX_HELD_BYTES) { held.push(Buffer.from(data)); heldBytes += data.length }
        return
      }
      let msg
      try { msg = JSON.parse(String(data)) } catch { return }
      if (msg?.t === 'end') { if (starting) endHeld = true; return run?.endAudio() }
      if (msg?.t === 'cancel') { if (starting) cancelHeld = true; run?.cancel(); run = null; return }
      if (msg?.t !== 'start') return
      // The overlay's own id for the turn, echoed on everything about it, so a late message
      // from a stopped run never lands on the next one.
      const id = typeof msg.id === 'string' && RUN_ID.test(msg.id) ? msg.id : null
      if (starting || (run && !run.finished)) return sendJson({ t: 'error', id, message: 'The last turn is still finishing; try again in a moment.', code: 'busy' })
      starting = true
      held = []
      heldBytes = 0
      endHeld = false
      cancelHeld = false
      try {
        const access = await mayRun()
        if (!access.run) { sendJson({ t: 'error', id, message: access.reason, code: access.code }); return }
        let next = null
        next = await voiceTest.start({ pipeline: msg.pipeline, mode: msg.mode, conversationId: typeof msg.conversationId === 'string' ? msg.conversationId : null }, (m) => {
          if ((m.t === 'done' || m.t === 'error') && next && run === next) run = null
          sendJson({ ...m, id })
        })
        if (ws.readyState !== ws.OPEN || cancelHeld) { next.cancel(); return }
        run = next.finished ? null : next
        sendJson({ t: 'started', id, pipeline: next.pipeline, vad: next.vad })
        for (const chunk of held) next.audio(chunk)
        if (endHeld) next.endAudio()
      } catch (e) {
        sendJson({ t: 'error', id, message: String(e?.message || 'The pipeline did not start').slice(0, 300), code: e?.code || 'failed' })
      } finally {
        starting = false
        held = []
        heldBytes = 0
      }
    })

    // Say up front whether runs will be taken, so the overlay can explain before he talks.
    const access = await mayRun()
    sendJson({ t: 'ready', ...access })
  })

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { ws.terminate(); continue }
      ws.recheck?.()
      ws.isAlive = false
      ws.ping()
    }
  }, heartbeatMs)
  heartbeat.unref?.()
  server.on('close', () => clearInterval(heartbeat))
  return { close: () => { clearInterval(heartbeat); wss.close() } }
}
