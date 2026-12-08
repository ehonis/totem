// The Voice test's calls (home/voice-test-http.ts). The overlay is the desktop app's;
// the routes are behind the same sign-in as the rest of /api/home.
import { api, authHeaders, getSecret } from '../../api'
import { socketProtocols } from '../../chat/browserInput'
import { getApprovalCode } from '../../approvalCode'

export type VoicePipeline = {
  id: string
  name: string
  conversationEngine: string | null
  sttEngine: string | null
  ttsEngine: string | null
  ttsVoice: string | null
  preferLocalIntents: boolean
  /** HA itself has a wake word engine for it, so "Hey Totem" can start a run here. */
  wakeWord: boolean
}

export type VoiceTestInfo = {
  sampleRate: number
  pipelines: VoicePipeline[]
  defaultPipeline: string | null
  agents: { id: string; name: string }[]
  /** The nightstand speaker, when a voice satellite is set (HOME_SATELLITE_ENTITY). */
  speaker: { entityId: string; name: string } | null
}

export type AgentKind = 'local' | 'totem' | 'other' | 'unknown'
export type VoiceAgent = { kind: AgentKind; label: string; engine: string | null }

/** One of HA's pipeline events as the bridge passes it on (home/voice-test.ts publicEvent). `at` is the bridge's clock. */
export type VoiceEvent = { type: string; at: number; data: Record<string, any> }

export type StageKey = 'wake' | 'listen' | 'stt' | 'intent' | 'tts'
export type VoiceStage = { key: StageKey; label: string; ms: number; start: number; end: number }

/** home/voice-test.ts timeline */
export type VoiceSummary = {
  stages: VoiceStage[]
  responseMs: number | null
  totalMs: number | null
  heard: string | null
  speech: string | null
  agent: VoiceAgent | null
  wakePhrase: string | null
  done: boolean
  error: { code: string | null; message: string } | null
}

export type VoiceMode = 'ptt' | 'vad' | 'wake'

/** `id` is the overlay's own turn id, echoed so a stopped run's last word never lands on the next turn. */
export type ServerMessage =
  | { t: 'ready'; run: boolean; reason?: string; code?: string }
  | { t: 'started'; id: string | null; pipeline: { id: string; name: string }; vad: boolean }
  | { t: 'event'; id: string | null; event: VoiceEvent }
  | { t: 'done'; id: string | null; summary: VoiceSummary }
  | { t: 'error'; id: string | null; message: string; code?: string }

export const VOICE_TEST_WS_PATH = '/api/home/voice-test/ws'
export const VOICE_TEST_SUBPROTOCOL = 'totem.voicetest.v1'

export const getVoiceTestInfo = () => api<VoiceTestInfo>('/api/home/voice-test')

export function openVoiceSocket(): WebSocket {
  const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${VOICE_TEST_WS_PATH}`
  // Starting a run takes a session or the approval code (never the bearer alone), as driving
  // the chat's browser does; a browser cannot set a header on a WebSocket, so the code rides
  // in the subprotocol list.
  const ws = new WebSocket(url, socketProtocols(VOICE_TEST_SUBPROTOCOL, getSecret(), getApprovalCode()))
  ws.binaryType = 'arraybuffer'
  return ws
}

async function bytes(path: string): Promise<ArrayBuffer> {
  const r = await fetch(path, { headers: authHeaders() })
  if (!r.ok) {
    let message = `HTTP ${r.status}`
    try { message = (await r.json())?.error || message } catch { /* not JSON */ }
    throw new Error(message)
  }
  return r.arrayBuffer()
}

/** An answer's audio, through Totem (HA's own address and token stay on the server). */
export const fetchAnswerAudio = (audioId: string) => bytes(`/api/home/voice-test/audio/${encodeURIComponent(audioId)}`)
/** The brown-noise loop Music Assistant plays, from HA's media. */
export const fetchBrownNoise = () => bytes('/api/home/voice-test/noise')
export const playOnSpeaker = (audioId: string) =>
  api<{ ok: boolean; speaker: string }>('/api/home/voice-test/speaker', { method: 'POST', body: JSON.stringify({ audioId }) })
