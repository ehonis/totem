// One spoken turn as the overlay shows it: the stage strip, what he said, who answered,
// what was said back, and how long each part took. Built from the bridge's messages
// (home/voice-test-http.ts); the bridge's summary has the final times (HA's own
// clock, home/voice-test.ts timeline), and until it comes each stage's time is the
// gap between its two events.
import type { ServerMessage, StageKey, VoiceAgent, VoiceEvent, VoiceMode, VoiceSummary } from './api'

export type Turn = {
  id: string
  mode: VoiceMode
  pipeline: string
  /** The overlay's clock (performance.now() or Date.now(); one, consistently). */
  startedAt: number
  events: VoiceEvent[]
  /** When his words ended on this machine: the release, or HA's end-of-speech arriving. */
  speechEndAt: number | null
  summary: VoiceSummary | null
  error: string | null
  audioId: string | null
  /** From the end of his words to the answer starting to play here (or being sent to the speaker). */
  heardBackMs: number | null
  playedOn: 'here' | 'speaker' | null
}

export type StageState = 'pending' | 'active' | 'done' | 'failed' | 'skipped'
export type StageRow = { key: StageKey; label: string; state: StageState; ms: number | null }

const LABELS: Record<StageKey, string> = { wake: 'Wake word', listen: 'Listening', stt: 'Speech to text', intent: 'Thinking', tts: 'Text to speech' }
const ORDER: StageKey[] = ['wake', 'listen', 'stt', 'intent', 'tts']

export function newTurn(id: string, mode: VoiceMode, pipeline: string, startedAt: number): Turn {
  return { id, mode, pipeline, startedAt, events: [], speechEndAt: null, summary: null, error: null, audioId: null, heardBackMs: null, playedOn: null }
}

/** The turn after one message from the bridge. */
export function applyMessage(turn: Turn, msg: ServerMessage, now: number): Turn {
  if (msg.t === 'event') {
    const e = msg.event
    const next = { ...turn, events: [...turn.events, e] }
    if ((e.type === 'stt-vad-end' || e.type === 'stt-end') && next.speechEndAt === null) next.speechEndAt = now
    if (e.type === 'tts-end' && typeof e.data.audioId === 'string') next.audioId = e.data.audioId
    if (e.type === 'error') next.error = String(e.data.message || 'The pipeline failed')
    return next
  }
  if (msg.t === 'done') return { ...turn, summary: msg.summary, error: msg.summary.error?.message ?? turn.error }
  if (msg.t === 'error') return { ...turn, error: msg.message }
  return turn
}

const firstOf = (events: VoiceEvent[], types: string[]) => events.find((e) => types.includes(e.type)) || null

/** The strip: every stage in order, with its state and time. */
export function stageRows(turn: Turn): StageRow[] {
  const over = Boolean(turn.summary || turn.error)
  const ev = (type: string) => firstOf(turn.events, [type])
  const listenEnded = turn.speechEndAt !== null || Boolean(ev('stt-vad-end') || ev('stt-end'))
  // Each stage's start and end events; listening ends at his release too (this machine's clock),
  // so its time and speech to text's wait for the bridge's summary.
  const marks: Record<StageKey, { started: boolean; ended: boolean; span: [VoiceEvent | null, VoiceEvent | null] | null }> = {
    wake: { started: Boolean(ev('wake_word-start')), ended: Boolean(ev('wake_word-end')), span: [ev('wake_word-start'), ev('wake_word-end')] },
    listen: { started: Boolean(ev('stt-start')), ended: listenEnded, span: null },
    stt: { started: listenEnded, ended: Boolean(ev('stt-end')), span: null },
    intent: { started: Boolean(ev('intent-start')), ended: Boolean(ev('intent-end')), span: [ev('intent-start'), ev('intent-end')] },
    tts: { started: Boolean(ev('tts-start')), ended: Boolean(ev('tts-end')), span: [ev('tts-start'), ev('tts-end')] },
  }
  return ORDER.filter((key) => key !== 'wake' || turn.mode === 'wake').map((key): StageRow => {
    const label = LABELS[key]
    const final = turn.summary?.stages.find((x) => x.key === key)
    if (final) return { key, label, state: 'done', ms: final.ms }
    const m = marks[key]
    if (m.ended) {
      const [a, b] = m.span || [null, null]
      return { key, label, state: 'done', ms: a && b && b.at >= a.at ? Math.round(b.at - a.at) : null }
    }
    return { key, label, state: m.started ? (over ? 'failed' : 'active') : (over ? 'skipped' : 'pending'), ms: null }
  })
}

export function heardOf(turn: Turn): string | null {
  return turn.summary?.heard ?? firstOf(turn.events, ['stt-end'])?.data.text ?? null
}

export function speechOf(turn: Turn): string | null {
  return turn.summary?.speech ?? firstOf(turn.events, ['intent-end'])?.data.speech ?? firstOf(turn.events, ['tts-start'])?.data.text ?? null
}

export function agentOf(turn: Turn): VoiceAgent | null {
  if (turn.summary?.agent) return turn.summary.agent
  const end = firstOf(turn.events, ['intent-end'])
  const start = firstOf(turn.events, ['intent-start'])
  if (end?.data.processedLocally) return { kind: 'local', label: 'Home Assistant (local intent)', engine: start?.data.engine ?? null }
  return (start?.data.agent as VoiceAgent | undefined) ?? null
}

/**
 * A wake run that ended because nobody said the wake word: not a turn at all (HA's
 * `wake-word-timeout` after its listening window), so it is neither kept nor shown as failed.
 */
export const wakeTimedOut = (turn: Turn) => turn.mode === 'wake'
  && !turn.events.some((e) => e.type === 'wake_word-end')
  && turn.events.some((e) => e.type === 'error' && e.data.code === 'wake-word-timeout')

/** Whether HA asked to keep listening (a follow-up question). */
export const continues = (turn: Turn) => Boolean(firstOf(turn.events, ['intent-end'])?.data.continueConversation)
export const conversationIdOf = (turn: Turn): string | null => firstOf(turn.events, ['intent-end'])?.data.conversationId ?? null

export const ms = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n >= 10_000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`)
