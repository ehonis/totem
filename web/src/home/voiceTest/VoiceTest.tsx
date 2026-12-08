// The Voice test: the whole window, talking to the house the way the nightstand Voice PE
// will (docs/home.md § Voice test). The microphone streams to Home Assistant's Assist
// pipeline through Totem (home/voice-test-http.ts); the answer HA speaks plays here
// through an approximation of the speaker it will come out of, over the room's brown
// noise if he wants it, with every stage timed. Desktop app only (HomeView opens it).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Hi } from '../../icons'
import { ArrowPathIcon, MicrophoneIcon, PlayIcon, SpeakerWaveIcon, StopIcon, XMarkIcon } from '@heroicons/react/24/outline'
import {
  fetchAnswerAudio, fetchBrownNoise, getVoiceTestInfo, openVoiceSocket, playOnSpeaker,
  type ServerMessage, type VoiceMode, type VoiceTestInfo,
} from './api'
import { startCapture, micProblem, type Capture } from './capture'
import { PreRoll } from './pcm'
import { DUCK_SECONDS, NOISE_DUCKED, NOISE_LEVEL, OUTPUT_PROFILES, profileById, wireProfile, type OutputProfile } from './sound'
import { agentOf, applyMessage, continues, conversationIdOf, heardOf, ms, newTurn, speechOf, stageRows, wakeTimedOut, type Turn } from './turn'
import './voiceTest.css'

export type Phase = 'starting' | 'idle' | 'wake' | 'listening' | 'thinking' | 'speaking'

const PREF_KEY = 'totem.home.voiceTest'
type Prefs = { pipeline: string | null; mode: VoiceMode; profile: OutputProfile['id']; noise: boolean; noiseLevel: number; speaker: boolean }
const DEFAULT_PREFS: Prefs = { pipeline: null, mode: 'ptt', profile: 'voice-pe', noise: false, noiseLevel: NOISE_LEVEL, speaker: false }
const readPrefs = (): Prefs => {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') } } catch { return DEFAULT_PREFS }
}
const keepPrefs = (p: Prefs) => { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)) } catch { /* private window */ } }

const MAX_HISTORY = 30
const PRE_ROLL_SAMPLES = 16_000 * 0.25 // a quarter second before the button went down
const now = () => performance.now()
// A turn's id (echoed by the bridge on everything about it). randomUUID is missing outside a secure context.
const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`)

const CAPTION: Record<Phase, string> = {
  starting: 'Getting ready…',
  idle: '',
  wake: 'Say “Hey Totem”',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
}

const MODES: { id: VoiceMode; label: string; hint: string }[] = [
  { id: 'ptt', label: 'Hold to talk', hint: 'Hold Space or the orb while you talk' },
  { id: 'vad', label: 'Tap to talk', hint: 'Tap once; Home Assistant hears when you stop' },
  { id: 'wake', label: 'Hey Totem', hint: 'Listens for the wake word in Home Assistant' },
]

const AGENT_TONE: Record<string, string> = { local: 'local', totem: 'totem', other: 'other', unknown: 'other' }

export default function VoiceTest({ onClose }: { onClose: () => void }) {
  const [prefs, setPrefs] = useState<Prefs>(readPrefs)
  const setPref = <K extends keyof Prefs>(key: K, value: Prefs[K]) => setPrefs((p) => { const next = { ...p, [key]: value }; keepPrefs(next); return next })
  const [info, setInfo] = useState<VoiceTestInfo | null>(null)
  const [infoError, setInfoError] = useState<string | null>(null)
  const [socketState, setSocketState] = useState<'connecting' | 'open' | 'closed'>('connecting')
  const [mic, setMic] = useState<{ state: 'opening' | 'ready' | 'denied' | 'error'; message?: string }>({ state: 'opening' })
  const [phase, setPhaseState] = useState<Phase>('starting')
  const [level, setLevel] = useState(0)
  const [turn, setTurnState] = useState<Turn | null>(null)
  const [history, setHistory] = useState<Turn[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [noiseError, setNoiseError] = useState<string | null>(null)
  const [openTurn, setOpenTurn] = useState<string | null>(null)
  // Whether the bridge takes runs from this window (a session or the approval code, never the bearer alone).
  const [access, setAccess] = useState<{ run: boolean; reason?: string; code?: string } | null>(null)
  // HA's own end-of-speech detection is on for the turn in progress (push-to-talk falls back to it on an HA that refuses no_vad).
  const [turnVad, setTurnVad] = useState(false)
  const accessRef = useRef(access)
  accessRef.current = access

  const ws = useRef<WebSocket | null>(null)
  const ctx = useRef<AudioContext | null>(null)
  const capture = useRef<Capture | null>(null)
  const preRoll = useRef(new PreRoll(PRE_ROLL_SAMPLES))
  const streaming = useRef(false)
  const phaseRef = useRef<Phase>('starting')
  const turnRef = useRef<Turn | null>(null)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const infoRef = useRef(info)
  infoRef.current = info
  const out = useRef<{ input: GainNode; nodes: AudioNode[] } | null>(null)
  const noise = useRef<{ source: AudioBufferSourceNode; gain: GainNode } | null>(null)
  const noiseBuffer = useRef<AudioBuffer | null>(null)
  const playing = useRef<AudioBufferSourceNode | null>(null)
  const finishing = useRef<{ done: boolean; played: boolean }>({ done: false, played: false })
  const alive = useRef(true)
  const micReady = useRef(false)
  micReady.current = mic.state === 'ready'
  const micAttempt = useRef(0)
  const reconnect = useRef<() => void>(() => {})
  const dialog = useRef<HTMLDivElement | null>(null)
  const speakTimer = useRef(0)
  const restartTimer = useRef(0)

  const setPhase = (p: Phase) => { phaseRef.current = p; setPhaseState(p) }
  const setTurn = (t: Turn | null) => { turnRef.current = t; setTurnState(t) }

  const pipeline = useMemo(() => {
    if (!info) return null
    return info.pipelines.find((p) => p.id === prefs.pipeline) || info.pipelines.find((p) => p.id === info.defaultPipeline) || info.pipelines[0] || null
  }, [info, prefs.pipeline])
  const modes = MODES.filter((m) => m.id !== 'wake' || pipeline?.wakeWord)
  const mode: VoiceMode = modes.some((m) => m.id === prefs.mode) ? prefs.mode : 'ptt'
  const modeRef = useRef(mode)
  modeRef.current = mode
  const pipelineRef = useRef(pipeline)
  pipelineRef.current = pipeline

  // ---- audio out ---------------------------------------------------------------

  const audio = () => {
    if (!ctx.current) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      ctx.current = new AC()
    }
    if (ctx.current.state === 'suspended') void ctx.current.resume()
    return ctx.current
  }

  // The speaker's approximation sits between everything that plays and the Mac's output.
  useEffect(() => {
    const c = ctx.current
    if (!c) return
    const input = out.current?.input || c.createGain()
    if (out.current) { input.disconnect(); for (const n of out.current.nodes) n.disconnect() }
    out.current = { input, nodes: wireProfile(c, input, c.destination, profileById(prefs.profile)) }
  }, [prefs.profile, mic.state])

  const output = () => {
    const c = audio()
    if (!out.current) {
      const input = c.createGain()
      out.current = { input, nodes: wireProfile(c, input, c.destination, profileById(prefsRef.current.profile)) }
    }
    return out.current.input
  }

  const duck = (down: boolean) => {
    const n = noise.current
    if (!n || !ctx.current) return
    const level = prefsRef.current.noiseLevel
    n.gain.gain.setTargetAtTime(down ? level * (NOISE_DUCKED / NOISE_LEVEL) : level, ctx.current.currentTime, DUCK_SECONDS / 3)
  }

  // Room noise: the brown-noise loop, quietly, under everything.
  useEffect(() => {
    let cancelled = false
    const stop = () => {
      const n = noise.current
      noise.current = null
      if (n) { try { n.source.stop() } catch { /* not started */ } n.source.disconnect(); n.gain.disconnect() }
    }
    if (!prefs.noise) { stop(); return }
    ;(async () => {
      try {
        const c = audio()
        if (!noiseBuffer.current) noiseBuffer.current = await c.decodeAudioData(await fetchBrownNoise())
        if (cancelled || noise.current) return
        const source = c.createBufferSource()
        source.buffer = noiseBuffer.current
        source.loop = true
        const gain = c.createGain()
        gain.gain.value = 0
        source.connect(gain).connect(output())
        source.start()
        noise.current = { source, gain }
        setNoiseError(null)
        duck(phaseRef.current === 'speaking')
      } catch (e) {
        if (!cancelled) setNoiseError(`Couldn't play the brown noise: ${(e as Error)?.message || e}`)
      }
    })()
    return () => { cancelled = true; stop() }
  }, [prefs.noise]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { duck(phaseRef.current === 'speaking') }, [prefs.noiseLevel]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- a turn's end ------------------------------------------------------------

  const begin = useCallback((how: VoiceMode, conversationId: string | null = null) => {
    const socket = ws.current
    const p = pipelineRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN || !p || turnRef.current) return
    if (!micReady.current || accessRef.current?.run === false) return
    window.clearTimeout(restartTimer.current)
    audio()
    setNotice(null)
    setTurnVad(how !== 'ptt')
    finishing.current = { done: false, played: false }
    const id = newId()
    setTurn(newTurn(id, how, p.name, now()))
    setPhase(how === 'wake' ? 'wake' : 'listening')
    socket.send(JSON.stringify({ t: 'start', id, pipeline: p.id, mode: how, ...(conversationId ? { conversationId } : {}) }))
    streaming.current = true
    // What he started saying as the button went down.
    if (how !== 'wake') for (const chunk of preRoll.current.take()) socket.send(chunk as Int16Array<ArrayBuffer>)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const settle = () => {
    const t = turnRef.current
    if (!t || !finishing.current.done || !finishing.current.played) return
    // Nobody said the wake word in HA's window: not a turn, so nothing is kept or shown as failed.
    const quiet = wakeTimedOut(t)
    if (!quiet) setHistory((h) => [t, ...h.filter((x) => x.id !== t.id)].slice(0, MAX_HISTORY))
    setTurn(null)
    setPhase('idle')
    duck(false)
    if (!alive.current) return
    // A follow-up question opens the mic again, as the satellite does; wake mode listens again.
    const follow = !t.error && continues(t) && t.mode !== 'ptt'
    if (follow) restartTimer.current = window.setTimeout(() => begin(t.mode === 'wake' ? 'vad' : t.mode, conversationIdOf(t)), 250)
    else if (modeRef.current === 'wake' && t.mode === 'wake' && t.error !== 'Stopped') {
      // Listening again at once after a quiet window or an answer; a real failure waits a little.
      restartTimer.current = window.setTimeout(() => begin('wake'), quiet || !t.error ? 150 : 3000)
    }
  }

  const endSpeech = () => {
    if (!streaming.current) return
    streaming.current = false
    const t = turnRef.current
    if (t && t.speechEndAt === null) setTurn({ ...t, speechEndAt: now() })
    ws.current?.send(JSON.stringify({ t: 'end' }))
    if (phaseRef.current === 'listening' || phaseRef.current === 'wake') setPhase('thinking')
  }

  const stopAll = () => {
    window.clearTimeout(restartTimer.current)
    window.clearTimeout(speakTimer.current)
    streaming.current = false
    if (playing.current) { try { playing.current.stop() } catch { /* ended */ } playing.current = null }
    if (turnRef.current) {
      ws.current?.send(JSON.stringify({ t: 'cancel' }))
      const t = turnRef.current
      setTurn({ ...t, error: t.error || 'Stopped' })
      finishing.current = { done: true, played: true }
      settle()
    }
  }

  async function speak(t: Turn, audioId: string) {
    const c = audio()
    let buffer: AudioBuffer | null = null
    try {
      buffer = await c.decodeAudioData(await fetchAnswerAudio(audioId))
    } catch (e) {
      setNotice(`Couldn't play the answer: ${(e as Error)?.message || e}`)
    }
    if (!alive.current || turnRef.current?.id !== t.id) return
    const heardBack = (from: number | null) => (from === null ? null : Math.round(now() - from))
    if (prefsRef.current.speaker && infoRef.current?.speaker) {
      try {
        await playOnSpeaker(audioId)
        const cur = turnRef.current
        if (cur?.id === t.id) setTurn({ ...cur, heardBackMs: heardBack(cur.speechEndAt), playedOn: 'speaker' })
        setPhase('speaking')
        duck(true)
        speakTimer.current = window.setTimeout(() => { finishing.current.played = true; settle() }, ((buffer?.duration ?? 3) + 0.4) * 1000)
        return
      } catch (e) {
        setNotice(`Couldn't play it on ${infoRef.current?.speaker?.name}: ${(e as Error)?.message || e}. Playing here instead.`)
      }
    }
    if (!buffer) { finishing.current.played = true; settle(); return }
    const source = c.createBufferSource()
    source.buffer = buffer
    source.connect(output())
    source.onended = () => {
      if (playing.current === source) playing.current = null
      finishing.current.played = true
      settle()
    }
    playing.current = source
    duck(true)
    setPhase('speaking')
    source.start()
    const cur = turnRef.current
    if (cur?.id === t.id) setTurn({ ...cur, heardBackMs: heardBack(cur.speechEndAt), playedOn: 'here' })
  }

  const onMessage = (msg: ServerMessage) => {
    if (msg.t === 'ready') { setAccess({ run: msg.run, reason: msg.reason, code: msg.code }); return }
    // A refusal after `ready` said yes (the code replaced, the session ended): stop offering to talk.
    if (msg.t === 'error' && msg.code?.startsWith('APPROVAL_')) setAccess({ run: false, reason: msg.message, code: msg.code })
    const t = turnRef.current
    // Only the turn in progress: a stopped run's last word never lands on the next one.
    if (!t || msg.id !== t.id) return
    if (msg.t === 'started') { setTurnVad(msg.vad); return }
    const next = applyMessage(t, msg, now())
    setTurn(next)
    if (msg.t === 'event') {
      const type = msg.event.type
      if (type === 'wake_word-end') { preRoll.current.take(); setPhase('listening') }
      if (type === 'stt-vad-end' || type === 'stt-end') {
        streaming.current = false
        if (phaseRef.current === 'listening' || phaseRef.current === 'wake') setPhase('thinking')
      }
      if (type === 'intent-start' && phaseRef.current !== 'speaking') setPhase('thinking')
      if (type === 'tts-end') {
        if (next.audioId) void speak(next, next.audioId)
        else setNotice('Home Assistant\'s answer had no audio Totem could fetch.')
      }
      return
    }
    if (msg.t === 'done' || msg.t === 'error') {
      streaming.current = false
      finishing.current.done = true
      if (!next.audioId || msg.t === 'error') finishing.current.played = true
      settle()
    }
  }
  const onMessageRef = useRef(onMessage)
  onMessageRef.current = onMessage

  // ---- set up: the pipelines, the socket, the microphone ------------------------

  const loadInfo = useCallback(() => {
    setInfoError(null)
    getVoiceTestInfo().then(setInfo, (e) => setInfoError((e as Error)?.message || 'Home Assistant is not answering'))
  }, [])
  useEffect(loadInfo, [loadInfo])

  useEffect(() => {
    let stopped = false
    let delay = 800
    let timer = 0
    const connect = () => {
      if (stopped) return
      setSocketState('connecting')
      let socket: WebSocket
      try { socket = openVoiceSocket() } catch { setSocketState('closed'); timer = window.setTimeout(connect, delay); return }
      ws.current = socket
      socket.onopen = () => { delay = 800; setSocketState('open') }
      socket.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return
        try { onMessageRef.current(JSON.parse(ev.data) as ServerMessage) } catch { /* not ours */ }
      }
      socket.onclose = () => {
        if (ws.current === socket) ws.current = null
        if (stopped) return
        setSocketState('closed')
        setAccess(null)
        if (turnRef.current) onMessageRef.current({ t: 'error', id: turnRef.current.id, message: 'Lost the connection to Totem', code: 'closed' })
        timer = window.setTimeout(connect, delay)
        delay = Math.min(10_000, delay * 2)
      }
    }
    // Ask again at once (Check again on the sign-in card): a new socket is a new `ready`.
    reconnect.current = () => {
      window.clearTimeout(timer)
      delay = 800
      const old = ws.current
      ws.current = null
      if (old) { old.onclose = null; old.close() }
      setAccess(null)
      connect()
    }
    connect()
    return () => { stopped = true; window.clearTimeout(timer); ws.current?.close(); ws.current = null }
  }, [])

  // One attempt at a time: a capture that finishes opening after the overlay closed, or after
  // a newer Try again, is let go at once, so the mic is never left on.
  const openMicrophone = useCallback(async () => {
    const attempt = ++micAttempt.current
    setMic({ state: 'opening' })
    capture.current?.stop()
    capture.current = null
    try {
      const cap = await startCapture(audio(), (chunk, lvl) => {
        if (!alive.current) return
        if (streaming.current && ws.current?.readyState === WebSocket.OPEN) ws.current.send(chunk as Int16Array<ArrayBuffer>)
        else preRoll.current.push(chunk)
        if (phaseRef.current === 'listening' || phaseRef.current === 'wake') setLevel(lvl)
      })
      if (!alive.current || attempt !== micAttempt.current) { cap.stop(); return }
      capture.current = cap
      setMic({ state: 'ready' })
    } catch (e) {
      if (!alive.current || attempt !== micAttempt.current) return
      const p = micProblem(e)
      setMic({ state: p.denied ? 'denied' : 'error', message: p.message })
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    alive.current = true
    dialog.current?.focus()
    void openMicrophone()
    return () => {
      alive.current = false
      window.clearTimeout(restartTimer.current)
      window.clearTimeout(speakTimer.current)
      if (turnRef.current) ws.current?.send(JSON.stringify({ t: 'cancel' }))
      try { playing.current?.stop() } catch { /* ended */ }
      capture.current?.stop()
      capture.current = null
      void ctx.current?.close()
      ctx.current = null
    }
  }, [openMicrophone])

  // Ready once the pipelines, the socket and the mic are.
  useEffect(() => {
    if (phaseRef.current !== 'starting') return
    if (info && socketState === 'open' && mic.state !== 'opening') setPhase('idle')
  }, [info, socketState, mic.state])

  // Wake mode listens as soon as it is picked and everything is ready; after a run, settle()
  // starts the next one (with a pause after an error), so this does not follow the phase.
  const ready = phase !== 'starting' && socketState === 'open' && mic.state === 'ready' && Boolean(info?.pipelines.length)
  useEffect(() => {
    if (mode === 'wake' && ready && phaseRef.current === 'idle' && !turnRef.current) begin('wake')
    if (mode !== 'wake' && turnRef.current?.mode === 'wake' && phaseRef.current === 'wake') stopAll()
  }, [mode, ready, begin]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- talking: Space, the orb, Esc --------------------------------------------

  const press = () => {
    if (phaseRef.current === 'speaking' || phaseRef.current === 'thinking') { stopAll(); return }
    if (modeRef.current === 'ptt') begin('ptt')
    else if (modeRef.current === 'vad') {
      if (phaseRef.current === 'listening') endSpeech()
      else begin('vad')
    } else if (modeRef.current === 'wake') {
      if (phaseRef.current === 'wake') stopAll()
      else if (phaseRef.current === 'idle') begin('wake')
    }
  }
  const release = () => { if (modeRef.current === 'ptt' && turnRef.current?.mode === 'ptt' && phaseRef.current === 'listening') endSpeech() }

  const keys = useRef({ press, release, onClose })
  keys.current = { press, release, onClose }
  useEffect(() => {
    // Only a field that takes text keeps Space; a checkbox, a slider or a select would otherwise
    // swallow every hold-to-talk after one click on the settings.
    const typing = (el: EventTarget | null) => el instanceof HTMLElement
      && el.closest('textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"])') !== null
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); keys.current.onClose(); return }
      if (e.code !== 'Space' || typing(e.target)) return
      // Also keeps a focused button from being pressed by the same Space.
      e.preventDefault()
      if (e.repeat) return
      keys.current.press()
    }
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || typing(e.target)) return
      e.preventDefault()
      keys.current.release()
    }
    // Leaving the window with Space held (⌘-Tab) never sends its keyup: that is a release too.
    const away = () => keys.current.release()
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', away)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', away) }
  }, [])

  // ---- drawing -----------------------------------------------------------------

  const shown = turn || history[0] || null
  const problem = infoError
    ? { title: 'Home Assistant isn\'t answering', body: infoError, action: <button type="button" className="vt-btn" onClick={loadInfo}><Hi icon={ArrowPathIcon} size={16} /> Try again</button> }
    : mic.state === 'denied' || mic.state === 'error'
      ? { title: mic.state === 'denied' ? 'Microphone blocked' : 'No microphone', body: mic.message || '', action: <button type="button" className="vt-btn" onClick={() => void openMicrophone()}><Hi icon={ArrowPathIcon} size={16} /> Try again</button> }
      : socketState === 'closed'
        ? { title: 'Reconnecting to Totem…', body: 'The voice test\'s connection dropped; it comes back on its own.', action: null }
        : access && !access.run
          ? {
              // A replaced, wrong or tampered code is fixed in Settings → Security, not by signing in.
              title: access.code?.startsWith('APPROVAL_CODE_') ? 'Update the approval code' : 'Sign in to talk to the house',
              // The usual case in words of its own; a wrong or replaced approval code in the bridge's.
              body: access.code === 'APPROVAL_NEEDS_OWNER' || !access.reason
                ? 'The voice test speaks to Home Assistant as you, so it needs this window signed in, or the approval code on this device (Settings → Security). The bridge secret alone is not enough.'
                : access.reason,
              action: <button type="button" className="vt-btn" onClick={() => reconnect.current()}><Hi icon={ArrowPathIcon} size={16} /> Check again</button>,
            }
          : info && !info.pipelines.length
            ? { title: 'No voice pipelines', body: 'Home Assistant has no Assist pipelines yet. Set one up in Home → Admin → Voice.', action: null }
            : null
  const blocked = Boolean(problem) || phase === 'starting'
  const modeHint = MODES.find((m) => m.id === mode)?.hint || ''
  const caption = blocked ? '' : phase === 'idle'
    ? (mode === 'ptt' ? 'Hold Space to talk' : mode === 'vad' ? 'Press Space or tap the orb to talk' : 'Waking up…')
    : phase === 'listening' && mode === 'ptt'
      // This HA would not leave its own VAD off, so a pause ends the turn before the release does.
      ? (turnVad ? 'Listening · let go when you’re done (Home Assistant also stops at a pause)' : 'Listening · let go when you’re done')
      : phase === 'listening' && turn?.mode === 'vad' ? 'Listening · stops when you do'
        : phase === 'speaking' && turn?.playedOn === 'speaker' ? `Playing on ${info?.speaker?.name}`
          : CAPTION[phase]
  const profile = profileById(prefs.profile)
  // Totem's socket first; then whether Home Assistant answered the overlay's read.
  const conn = socketState !== 'open'
    ? { tone: socketState, label: socketState === 'connecting' ? 'Connecting' : 'Offline' }
    : infoError ? { tone: 'closed', label: 'Home Assistant offline' } : { tone: 'open', label: 'Connected' }

  const view = (
    <div ref={dialog} tabIndex={-1} className={`vt phase-${blocked && phase !== 'starting' ? 'blocked' : phase}`} role="dialog" aria-modal="true" aria-label="Voice test">
      <header className="vt-top">
        <div className="vt-title">
          <strong>Voice test</strong>
          <span>{pipeline ? `${pipeline.name} pipeline` : 'Home Assistant’s Assist pipeline'} · as the Voice PE hears you</span>
        </div>
        <span className={`vt-conn ${conn.tone}`} role="status"><span className="vt-dot" aria-hidden />{conn.label}</span>
        <button type="button" className="vt-icon" onClick={onClose} aria-label="Close voice test" title="Close (Esc)"><Hi icon={XMarkIcon} size={22} /></button>
      </header>

      <div className="vt-body">
        <main className="vt-stage">
          <div className="vt-words" aria-live="polite">
            {shown && heardOf(shown) !== null && <p className="vt-heard">“{heardOf(shown) || '…'}”</p>}
            {shown && agentOf(shown) && <span className={`vt-agent ${AGENT_TONE[agentOf(shown)!.kind]}`}>{agentOf(shown)!.label}</span>}
            {shown && speechOf(shown) && <p className="vt-speech">{speechOf(shown)}</p>}
            {shown?.error && shown.error !== 'Stopped' && <p className="vt-error">{shown.error}</p>}
          </div>

          <button
            type="button"
            className="vt-orb"
            style={{ '--lvl': phase === 'listening' || phase === 'wake' ? level : 0 } as React.CSSProperties}
            disabled={blocked}
            aria-label={phase === 'speaking' || phase === 'thinking' ? 'Stop' : mode === 'ptt' ? 'Hold to talk' : 'Talk'}
            onPointerDown={(e) => { if (mode === 'ptt' || phase === 'speaking' || phase === 'thinking') { e.currentTarget.setPointerCapture(e.pointerId); press() } }}
            onPointerUp={() => release()}
            onPointerCancel={() => release()}
            onClick={() => { if (mode !== 'ptt' && phase !== 'speaking' && phase !== 'thinking') press() }}
          >
            <span className="vt-orb-core" />
            <span className="vt-orb-ring" />
            <span className="vt-orb-glyph" aria-hidden><Hi icon={phase === 'speaking' || phase === 'thinking' ? StopIcon : MicrophoneIcon} size={30} /></span>
          </button>

          {problem ? (
            <div className="vt-problem" role="alert">
              <strong>{problem.title}</strong>
              <span>{problem.body}</span>
              {problem.action}
            </div>
          ) : (
            <div className="vt-caption">{caption}</div>
          )}
          {notice && <div className="vt-notice" role="status">{notice}</div>}

          <StageStrip turn={shown} />
        </main>

        <aside className="vt-side">
          <section className="vt-panel" aria-label="Settings">
            <label className="vt-field">
              <span>Pipeline</span>
              <select value={pipeline?.id || ''} disabled={!info?.pipelines.length || Boolean(turn)} onChange={(e) => setPref('pipeline', e.target.value)}>
                {!info?.pipelines.length && <option value="">{infoError ? 'Not available' : 'Loading…'}</option>}
                {info?.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              {pipeline && <small>{[pipeline.sttEngine, pipeline.conversationEngine, pipeline.ttsVoice || pipeline.ttsEngine].filter(Boolean).join(' → ')}{pipeline.preferLocalIntents ? ' · local intents first' : ''}</small>}
            </label>
            <div className="vt-field">
              <span>Talking</span>
              <div className="vt-seg" role="radiogroup" aria-label="Talking">
                {modes.map((m) => (
                  <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} disabled={Boolean(turn) && turn?.mode !== 'wake'} onClick={() => setPref('mode', m.id)}>{m.label}</button>
                ))}
              </div>
              <small>{modeHint}</small>
            </div>
            <label className="vt-field">
              <span>Output sounds like</span>
              <select value={prefs.profile} onChange={(e) => setPref('profile', e.target.value as OutputProfile['id'])}>
                {OUTPUT_PROFILES.map((p) => <option key={p.id} value={p.id}>{p.label}{p.id === 'raw' ? '' : ' (approx.)'}</option>)}
              </select>
              <small>{profile.note}</small>
            </label>
            <div className="vt-field">
              <label className="vt-switch">
                <input type="checkbox" checked={prefs.noise} onChange={(e) => setPref('noise', e.target.checked)} />
                <span>Room noise</span>
              </label>
              {prefs.noise && (
                <input type="range" min={0.02} max={0.6} step={0.01} value={prefs.noiseLevel} aria-label="Room noise level" onChange={(e) => setPref('noiseLevel', Number(e.target.value))} />
              )}
              <small>{noiseError || 'The brown-noise loop, quietly; it ducks while an answer plays'}</small>
            </div>
            {info?.speaker && (
              <div className="vt-field">
                <label className="vt-switch">
                  <input type="checkbox" checked={prefs.speaker} onChange={(e) => setPref('speaker', e.target.checked)} />
                  <span>Play on {info.speaker.name}</span>
                </label>
                <small>The answer plays on the nightstand speaker instead of this Mac</small>
              </div>
            )}
          </section>

          <section className="vt-panel vt-history" aria-label="This session">
            <h2>This session</h2>
            {!history.length && <p className="vt-empty">Nothing said yet. Try “turn off the lights”, “what’s the weather” or “what’s on my calendar today”.</p>}
            <ol>
              {history.map((t) => {
                const a = agentOf(t)
                const response = t.summary?.responseMs ?? null
                const open = openTurn === t.id
                return (
                  <li key={t.id} className={t.error && t.error !== 'Stopped' ? 'bad' : ''}>
                    <button type="button" className="vt-turn" aria-expanded={open} onClick={() => setOpenTurn(open ? null : t.id)}>
                      <span className="vt-turn-heard">{heardOf(t) || (t.error ? t.error : '—')}</span>
                      <span className="vt-turn-meta">
                        {a && <span className={`vt-agent small ${AGENT_TONE[a.kind]}`}>{a.kind === 'local' ? 'HA local' : a.kind === 'totem' ? 'Totem lane' : a.label}</span>}
                        <span>{ms(t.heardBackMs ?? response)}</span>
                      </span>
                    </button>
                    {open && (
                      <div className="vt-turn-more">
                        {speechOf(t) && <p>{speechOf(t)}</p>}
                        <StageStrip turn={t} compact />
                        {t.audioId && <ReplayButton audioId={t.audioId} play={(buf) => { const c = audio(); const s = c.createBufferSource(); s.buffer = buf; s.connect(output()); s.start() }} decode={(b) => audio().decodeAudioData(b)} />}
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  )
  return createPortal(view, document.body)
}

function StageStrip({ turn, compact = false }: { turn: Turn | null; compact?: boolean }) {
  if (!turn) {
    return (
      <div className={`vt-strip${compact ? ' compact' : ''} empty`} aria-label="Stages">
        {['Listening', 'Speech to text', 'Thinking', 'Text to speech'].map((l) => <div key={l} className="vt-step pending"><span className="vt-step-name">{l}</span><span className="vt-step-ms">—</span></div>)}
      </div>
    )
  }
  const rows = stageRows(turn)
  const total = turn.summary?.responseMs ?? null
  return (
    <div className={`vt-strip${compact ? ' compact' : ''}`} aria-label="Stages">
      {rows.map((r) => (
        <div key={r.key} className={`vt-step ${r.state}`}>
          <span className="vt-step-name">{r.label}</span>
          <span className="vt-step-ms">{r.state === 'active' ? '…' : r.state === 'skipped' ? '—' : r.state === 'failed' ? 'failed' : ms(r.ms)}</span>
        </div>
      ))}
      <div className={`vt-step total ${total !== null ? 'done' : 'pending'}`} title="From the end of your words to the answer being ready">
        <span className="vt-step-name">Response</span>
        <span className="vt-step-ms">{ms(total)}</span>
      </div>
      {turn.heardBackMs !== null && (
        <div className="vt-step total done" title={turn.playedOn === 'speaker' ? 'From the end of your words to the speaker being told to play' : 'From the end of your words to the first sound here'}>
          <span className="vt-step-name">{turn.playedOn === 'speaker' ? 'Sent to speaker' : 'Heard back'}</span>
          <span className="vt-step-ms">{ms(turn.heardBackMs)}</span>
        </div>
      )}
    </div>
  )
}

function ReplayButton({ audioId, play, decode }: { audioId: string; play: (b: AudioBuffer) => void; decode: (b: ArrayBuffer) => Promise<AudioBuffer> }) {
  const [state, setState] = useState<'idle' | 'loading' | 'gone'>('idle')
  return (
    <button
      type="button" className="vt-btn small" disabled={state !== 'idle'}
      onClick={async () => {
        setState('loading')
        try { play(await decode(await fetchAnswerAudio(audioId))); setState('idle') } catch { setState('gone') }
      }}
    >
      <Hi icon={state === 'gone' ? SpeakerWaveIcon : PlayIcon} size={14} /> {state === 'gone' ? 'No longer kept' : 'Play again'}
    </button>
  )
}
