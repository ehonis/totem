// home/voice-test.ts — the desktop's Voice test: one Assist pipeline run at a time,
// from the owner's microphone to HA's answer, timed stage by stage (docs/home.md
// § Voice test).
//
// Audio streams browser → Totem → HA over the client's one WebSocket
// (`assist_pipeline/run`, start at `stt` or `wake_word`, end at `tts`, 16 kHz mono
// 16-bit PCM in binary frames prefixed with the run's handler id). Nothing HA
// sends reaches the browser as it was sent: each event is cut down to the fields
// the overlay shows (`publicEvent`), its TTS file is given an id of Totem's own and
// fetched through Totem (`audio(id)`), and every text is scrubbed of the tokens the
// client knows. The HA token never leaves home/client.ts.
//
// Playing the answer on the nightstand speaker goes through the home service's
// `callService`, so the allowlist and the audit apply to it as to any control.
import { randomUUID } from 'node:crypto'
import { HomeError } from './client.ts'
import { DEFAULT_BROWN_MEDIA } from './alarms/compile.ts'

export const VOICE_TEST_SAMPLE_RATE = 16_000
export const VOICE_TEST_MODES = Object.freeze(['ptt', 'vad', 'wake'])
const PIPELINE_ID = /^[A-Za-z0-9_-]{1,64}$/
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,128}$/
const RUN_TIMEOUT_S = 60
const WAKE_TIMEOUT_S = 30
const MAX_AUDIO_BYTES = VOICE_TEST_SAMPLE_RATE * 2 * 65 // a little over a minute of speech
const MAX_EARLY_BYTES = VOICE_TEST_SAMPLE_RATE * 2 * 5 // held until HA names its handler
const AUDIO_KEEP_MS = 10 * 60_000
const MAX_AUDIO_KEPT = 40
const MAX_TTS_BYTES = 16 * 1024 * 1024
const MAX_NOISE_BYTES = 64 * 1024 * 1024
const PIPELINES_TTL_MS = 30_000
// Where a TTS answer and a media-source file live on HA: nothing else is fetched.
const TTS_PATH = /^\/api\/tts_proxy\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,299}$/
const MEDIA_PATH = /^\/media\/local\/[A-Za-z0-9_./-]{1,300}(\?authSig=[A-Za-z0-9_.-]{1,2000})?$/
const HA_LOCAL_AGENT = 'conversation.home_assistant'

const bad = (message) => new HomeError(message, { status: 400, code: 'bad_request' })
const clean = (value, max = 2000) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : null)

/** HA's ISO timestamps carry microseconds; read them to the millisecond. */
export function haTime(value) {
  if (typeof value !== 'string') return null
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:?\d\d)?$/.exec(value.trim())
  if (!m) return null
  const ms = Date.parse(`${m[1]}.${(m[2] || '0').padEnd(3, '0').slice(0, 3)}${m[3] || 'Z'}`)
  return Number.isFinite(ms) ? ms : null
}

/** A TTS url HA gave (relative, or absolute on HA itself) as the path to fetch, or null. */
export function ttsPath(url, haBase) {
  if (typeof url !== 'string' || !url) return null
  let path = url
  if (/^https?:\/\//i.test(url)) {
    let u, base
    try { u = new URL(url); base = new URL(haBase) } catch { return null }
    if (u.origin !== base.origin) return null
    path = `${u.pathname}${u.search}`
  }
  return TTS_PATH.test(path) ? path : null
}

/** Who answered: HA's own intents, Totem's voice lane, or another agent. */
export function agentOf({ engine, processedLocally }: { engine?: string; processedLocally?: boolean }, agents = []) {
  const named = agents.find((a) => a.id === engine)
  if (processedLocally) return { kind: 'local', label: 'Home Assistant (local intent)', engine: engine || null }
  if (!engine) return { kind: 'unknown', label: 'Unknown', engine: null }
  if (engine === HA_LOCAL_AGENT) return { kind: 'local', label: 'Home Assistant', engine }
  if (/totem/i.test(engine) || /totem/i.test(named?.name || '')) return { kind: 'totem', label: 'Totem voice lane', engine }
  return { kind: 'other', label: named?.name || engine, engine }
}

/**
 * One HA pipeline event as the overlay may see it: only these fields, every text
 * scrubbed, the TTS file swapped for `audioId`. Null for an event it does not show.
 */
export function publicEvent(event, { scrub = (t) => t, audioId = null, agents = [] } = {}) {
  const type = typeof event?.type === 'string' ? event.type : null
  const d = event?.data && typeof event.data === 'object' ? event.data : {}
  const text = (v, max) => { const c = clean(v, max); return c === null ? null : scrub(c) }
  switch (type) {
    case 'run-start': return { type, data: { language: text(d.language, 20) } }
    case 'wake_word-start': return { type, data: {} }
    case 'wake_word-end': return { type, data: { phrase: text(d.wake_word_output?.wake_word_phrase, 80) || text(d.wake_word_output?.wake_word_id, 80) } }
    case 'stt-start': return { type, data: { engine: text(d.engine, 120) } }
    case 'stt-vad-start':
    case 'stt-vad-end': return { type, data: {} }
    case 'stt-end': return { type, data: { text: text(d.stt_output?.text, 2000) ?? '' } }
    case 'intent-start': return { type, data: { engine: text(d.engine, 120), agent: agentOf({ engine: clean(d.engine, 120) }, agents) } }
    case 'intent-end': {
      const out = d.intent_output || {}
      const speech = out.response?.speech?.plain?.speech ?? out.response?.speech?.ssml?.speech
      return {
        type,
        data: {
          speech: text(speech, 4000) ?? '',
          responseType: text(out.response?.response_type, 40),
          processedLocally: d.processed_locally === true,
          continueConversation: out.continue_conversation === true,
          conversationId: CONVERSATION_ID.test(String(out.conversation_id || '')) ? out.conversation_id : null,
        },
      }
    }
    case 'tts-start': return { type, data: { engine: text(d.engine, 120), voice: text(d.voice, 120), text: text(d.tts_input, 4000) ?? '' } }
    case 'tts-end': return { type, data: { audioId, mime: text(d.tts_output?.mime_type, 60) } }
    case 'run-end': return { type, data: {} }
    case 'error': return { type, data: { code: text(d.code, 80), message: text(d.message, 300) || 'The pipeline failed' } }
    default: return null
  }
}

/**
 * The run's stages and their times from its public events, each `{ type, at, data }`
 * with `at` in Totem's clock. `speechEndAt` (Totem's clock) is when the owner let go
 * of push-to-talk; HA's own end of speech (`stt-vad-end`) wins when it came first.
 */
export function timeline(events, { speechEndAt = null, agents = [] } = {}) {
  const first = (type) => events.find((e) => e.type === type) || null
  const at = (type) => first(type)?.at ?? null
  const span = (key, label, start, end) => (start !== null && end !== null && end >= start ? { key, label, ms: Math.round(end - start), start, end } : null)
  const vadEnd = at('stt-vad-end')
  const heardEnd = [vadEnd, speechEndAt].filter((v) => v !== null).sort((a, b) => a - b)[0] ?? null
  const sttEnd = at('stt-end')
  const stages = [
    span('wake', 'Wake word', at('wake_word-start'), at('wake_word-end')),
    // A run that failed while he spoke listened until the failure.
    span('listen', 'Listening', at('stt-start'), heardEnd ?? sttEnd ?? at('error')),
    span('stt', 'Speech to text', heardEnd ?? at('stt-start'), sttEnd),
    span('intent', 'Thinking', at('intent-start'), at('intent-end')),
    span('tts', 'Text to speech', at('tts-start'), at('tts-end')),
  ].filter(Boolean)
  const answeredAt = at('tts-end') ?? at('intent-end')
  const from = heardEnd ?? sttEnd
  const intentEnd = first('intent-end')?.data || {}
  const engine = first('intent-start')?.data?.engine ?? null
  const error = first('error')?.data || null
  return {
    stages,
    // From the end of his words to the answer's audio being ready: what he waits through.
    responseMs: from !== null && answeredAt !== null && answeredAt >= from ? Math.round(answeredAt - from) : null,
    totalMs: events.length ? Math.round((events.at(-1).at) - events[0].at) : null,
    heard: first('stt-end')?.data?.text ?? null,
    speech: intentEnd.speech ?? first('tts-start')?.data?.text ?? null,
    agent: first('intent-end') || engine ? agentOf({ engine, processedLocally: intentEnd.processedLocally === true }, agents) : null,
    wakePhrase: first('wake_word-end')?.data?.phrase ?? null,
    done: Boolean(first('run-end') || error),
    error,
  }
}

export function createVoiceTest({
  client,
  service,
  satelliteEntity = () => process.env.HOME_SATELLITE_ENTITY,
  now = () => Date.now(),
  log = () => {},
}: { client?: any; service?: any; satelliteEntity?: () => string | undefined; now?: () => number; log?: (msg: string) => void } = {}) {
  const audioFiles = new Map() // id -> { path, mediaId, mime, at }
  let pipelinesCache = null // { at, value }
  let noVadRefused = false // this HA's run schema has no `no_vad` for a run starting at stt

  function keepAudio(path, mediaId, mime) {
    const t = now()
    for (const [id, f] of audioFiles) if (t - f.at > AUDIO_KEEP_MS) audioFiles.delete(id)
    while (audioFiles.size >= MAX_AUDIO_KEPT) audioFiles.delete(audioFiles.keys().next().value)
    const id = randomUUID()
    audioFiles.set(id, { path, mediaId: typeof mediaId === 'string' && mediaId.startsWith('media-source://tts/') ? mediaId : null, mime, at: t })
    return id
  }

  async function readPipelines({ fresh = false } = {}) {
    if (!fresh && pipelinesCache && now() - pipelinesCache.at < PIPELINES_TTL_MS) return pipelinesCache.value
    const [pipes, agents, states] = await Promise.all([
      client.command('assist_pipeline/pipeline/list'),
      client.command('conversation/agent/list').catch(() => ({ agents: [] })),
      client.command('get_states').catch(() => []),
    ])
    const list = (pipes?.pipelines || []).filter((p) => PIPELINE_ID.test(String(p?.id || '')))
    const wakeEngines = (Array.isArray(states) ? states : []).filter((s) => String(s?.entity_id || '').startsWith('wake_word.') && s.state !== 'unavailable')
    const value = {
      pipelines: list.map((p) => ({
        id: p.id,
        name: clean(p.name, 120) || p.id,
        conversationEngine: clean(p.conversation_engine, 120),
        sttEngine: clean(p.stt_engine, 120),
        ttsEngine: clean(p.tts_engine, 120),
        ttsVoice: clean(p.tts_voice, 120),
        preferLocalIntents: p.prefer_local_intents === true,
        // "Hey Totem" here needs a wake word engine in HA itself (a Voice PE wakes on the device).
        wakeWord: Boolean(p.wake_word_entity && wakeEngines.some((s) => s.entity_id === p.wake_word_entity)),
      })),
      preferred: PIPELINE_ID.test(String(pipes?.preferred_pipeline || '')) ? pipes.preferred_pipeline : null,
      agents: (agents?.agents || []).map((a) => ({ id: clean(a.id, 120), name: clean(a.name, 120) || clean(a.id, 120) })).filter((a) => a.id),
    }
    pipelinesCache = { at: now(), value }
    return value
  }

  /** What the overlay needs to start: the pipelines (Totem first), and where else it can play. */
  async function info() {
    const { pipelines, preferred, agents } = await readPipelines({ fresh: true })
    const totem = pipelines.find((p) => p.name === 'Totem')
    let speaker = null
    if (String(satelliteEntity() || '').trim() && service) {
      const targets = await service.alarmTargets().catch(() => null)
      if (targets?.satellite && targets?.speaker) {
        const state = await service.getState?.(targets.speaker).catch(() => null)
        speaker = { entityId: targets.speaker, name: clean(state?.name, 120) || targets.speaker }
      }
    }
    return {
      sampleRate: VOICE_TEST_SAMPLE_RATE,
      pipelines,
      defaultPipeline: totem?.id || preferred || pipelines[0]?.id || null,
      agents,
      speaker,
    }
  }

  /**
   * One pipeline run. `emit(message)` gets `{ t: 'event', event }` for each public
   * event (with `at`, Totem's clock), then one `{ t: 'done', summary }` or
   * `{ t: 'error', message, code }`. Returns `{ audio(chunk), endAudio(), cancel() }`.
   */
  // `pipeline` and `mode` come straight from the socket's JSON, so they are untrusted whatever
  // the type says: the two checks below are the guard (the caller already keeps `conversationId`
  // to a string or null).
  async function start({ pipeline, mode = 'ptt', conversationId = null }: { pipeline?: unknown; mode?: string; conversationId?: string | null } = {}, emit: (message: any) => void = () => {}) {
    if (!VOICE_TEST_MODES.includes(mode)) throw bad('mode is ptt, vad or wake')
    if (!PIPELINE_ID.test(String(pipeline || ''))) throw bad('pick a pipeline')
    const { pipelines, agents } = await readPipelines()
    const chosen = pipelines.find((p) => p.id === pipeline)
    if (!chosen) throw new HomeError('That pipeline is not in Home Assistant', { status: 404, code: 'not_found' })
    if (mode === 'wake' && !chosen.wakeWord) throw bad(`${chosen.name} has no wake word engine in Home Assistant`)

    const base = client.baseUrl()
    const events = []
    let handlerId = null
    let early = []
    let earlyBytes = 0
    let sentBytes = 0
    let audioOpen = true // HA still takes audio
    let endSent = false
    let speechEndAt = null
    let finished = false
    let skew = null // Totem's clock minus HA's, the smallest seen (the least delayed event)
    let stream = null
    let noVad = false
    let sawEvent = () => {}
    const firstEvent = new Promise((resolve) => { sawEvent = () => resolve('event') })

    const finish = (message) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      stream?.close({ unsubscribe: message.t === 'error' || message.cancelled === true }).catch(() => {})
      emit(message)
    }
    const timer = setTimeout(() => finish({ t: 'error', message: 'The run took over a minute; stopped.', code: 'timeout' }), (RUN_TIMEOUT_S + 10) * 1000)
    timer.unref?.()

    const frame = (bytes) => Buffer.concat([Buffer.from([handlerId]), bytes])
    const sendEnd = () => {
      if (endSent || handlerId === null) return
      endSent = true
      audioOpen = false
      stream?.sendBinary(Buffer.from([handlerId]))
    }

    function onEvent(raw) {
      sawEvent()
      if (finished) return
      const receivedAt = now()
      const haAt = haTime(raw?.timestamp)
      if (haAt !== null) skew = skew === null ? receivedAt - haAt : Math.min(skew, receivedAt - haAt)
      if (raw?.type === 'run-start') {
        const id = Number(raw?.data?.runner_data?.stt_binary_handler_id)
        if (Number.isInteger(id) && id >= 0 && id < 256) {
          handlerId = id
          for (const chunk of early) stream?.sendBinary(frame(chunk))
          early = []
          if (speechEndAt !== null) sendEnd()
        }
      }
      if (raw?.type === 'stt-vad-end' || raw?.type === 'stt-end') audioOpen = false
      let audioId = null
      if (raw?.type === 'tts-end') {
        const path = ttsPath(raw?.data?.tts_output?.url, base)
        if (path) audioId = keepAudio(path, raw.data.tts_output.media_id, clean(raw.data.tts_output.mime_type, 60))
      }
      const pub = publicEvent(raw, { scrub: client.scrub, audioId, agents })
      if (!pub) return
      const event: Record<string, any> = { ...pub, haAt }
      events.push(event)
      // HA's times, moved onto Totem's clock: stage lengths are HA's own, and a
      // push-to-talk release (Totem's clock) lines up with them.
      for (const e of events) e.at = e.haAt !== null && skew !== null ? e.haAt + skew : receivedAt
      emit({ t: 'event', event: { type: event.type, at: event.at, data: event.data } })
      if (event.type === 'run-end' || event.type === 'error') {
        finish({ t: 'done', summary: timeline(events.map(({ haAt: _h, ...e }) => e), { speechEndAt, agents }) })
      }
    }

    const open = (noVad) => {
      const input: Record<string, any> = { sample_rate: VOICE_TEST_SAMPLE_RATE }
      if (noVad) input.no_vad = true
      if (mode === 'wake') input.timeout = WAKE_TIMEOUT_S
      return client.stream('assist_pipeline/run', {
        start_stage: mode === 'wake' ? 'wake_word' : 'stt',
        end_stage: 'tts',
        pipeline: chosen.id,
        input,
        timeout: RUN_TIMEOUT_S,
        ...(conversationId && CONVERSATION_ID.test(conversationId) ? { conversation_id: conversationId } : {}),
      }, {
        onEvent,
        onClose: (error) => finish({ t: 'error', message: client.scrub(error?.message || 'Home Assistant connection closed'), code: 'closed' }),
        timeoutMs: (RUN_TIMEOUT_S + 15) * 1000,
      })
    }
    try {
      // Push-to-talk asks HA to leave its VAD off, so only the release ends his words. An HA
      // whose schema does not take `no_vad` for a run starting at speech to text refuses the
      // whole run at once (invalid_format): it is asked again without it, and not asked again.
      noVad = mode === 'ptt' && !noVadRefused
      stream = await open(noVad)
      if (noVad) {
        const verdict = await Promise.race([firstEvent, stream.result.then(() => 'ok', (e) => e)])
        if (verdict instanceof Error && (verdict as Error & { code?: string }).code === 'invalid_format') {
          noVadRefused = true
          noVad = false
          log('home voice test: Home Assistant does not take no_vad here; push-to-talk runs with its VAD on')
          stream = await open(false)
        }
      }
    } catch (error) {
      clearTimeout(timer)
      finished = true
      throw error
    }
    stream.result.catch((error) => finish({ t: 'error', message: client.scrub(error?.message || 'The pipeline did not start'), code: error?.code || 'failed' }))

    return {
      pipeline: { id: chosen.id, name: chosen.name },
      /** HA's own end-of-speech detection is on (tap to talk, wake, or push-to-talk on an HA that refused no_vad). */
      vad: !noVad,
      /** One chunk of 16 kHz mono s16le PCM. False once HA takes no more. */
      audio(chunk) {
        if (finished || !audioOpen || endSent) return false
        const bytes = Buffer.from(chunk)
        if (!bytes.length) return true
        if (sentBytes + earlyBytes + bytes.length > MAX_AUDIO_BYTES) { sendEnd(); return false }
        if (handlerId === null) {
          if (earlyBytes + bytes.length > MAX_EARLY_BYTES) return false
          early.push(bytes)
          earlyBytes += bytes.length
          return true
        }
        sentBytes += bytes.length
        return stream.sendBinary(frame(bytes))
      },
      /** He let go (push-to-talk): no more audio. */
      endAudio() {
        if (speechEndAt === null) speechEndAt = now()
        sendEnd()
      },
      cancel() {
        sendEnd()
        finish({ t: 'error', message: 'Stopped', code: 'cancelled', cancelled: true })
      },
      get finished() { return finished },
    }
  }

  /** A TTS answer by Totem's id: `{ bytes, type }`. */
  async function audio(id) {
    const f = typeof id === 'string' ? audioFiles.get(id) : null
    if (!f || now() - f.at > AUDIO_KEEP_MS) throw new HomeError('That answer is gone', { status: 404, code: 'not_found' })
    const got = await client.fetchMedia(f.path, { maxBytes: MAX_TTS_BYTES })
    return { bytes: got.bytes, type: /^audio\/[a-z0-9.+-]{1,40}$/.test(f.mime || '') ? f.mime : (/^audio\//.test(got.type) ? got.type : 'audio/mpeg') }
  }

  /**
   * The brown-noise loop Music Assistant plays (the alarm engine's file), from HA's media.
   * Read from HA each time and not kept: the overlay keeps its own copy for the session,
   * and the bridge holds nothing between them.
   */
  async function noise() {
    const resolved = await client.command('media_source/resolve_media', { media_content_id: DEFAULT_BROWN_MEDIA, expires: 300 })
    const url = typeof resolved?.url === 'string' ? resolved.url : ''
    if (!MEDIA_PATH.test(url) || url.includes('..')) throw new HomeError('Home Assistant gave the brown noise at an unexpected address', { status: 502, code: 'bad_media' })
    const got = await client.fetchMedia(url, { maxBytes: MAX_NOISE_BYTES, timeoutMs: 60_000 })
    const mime = clean(resolved.mime_type, 60)
    return { bytes: got.bytes, type: /^audio\//.test(mime || '') ? mime : (/^audio\//.test(got.type) ? got.type : 'audio/flac') }
  }

  /** Play an answer on the nightstand speaker instead of the Mac's, through the allowlist and audit. */
  async function playOnSpeaker(id, ctx = {}) {
    if (!String(satelliteEntity() || '').trim()) throw new HomeError('No voice satellite is set (HOME_SATELLITE_ENTITY)', { status: 409, code: 'not_configured' })
    const f = typeof id === 'string' ? audioFiles.get(id) : null
    if (!f?.mediaId) throw new HomeError('That answer is gone', { status: 404, code: 'not_found' })
    const targets = await service.alarmTargets()
    if (!targets?.speaker) throw new HomeError('No speaker found on the satellite', { status: 409, code: 'not_configured' })
    await service.callService({ domain: 'media_player', service: 'play_media', target: { entity_id: targets.speaker }, data: { media_content_id: f.mediaId, media_content_type: 'music', announce: true } }, ctx)
    return { ok: true, speaker: targets.speaker }
  }

  return { info, start, audio, noise, playOnSpeaker }
}
