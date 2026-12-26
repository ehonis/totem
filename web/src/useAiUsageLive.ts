/**
 * Live AI-quota subscription for the dashboard.
 *
 * One fetch-stream to `GET /api/ai-usage/stream` is shared by every mounted
 * limits surface (Settings › Usage, the Home Providers tile, the G U drawer).
 * Opening it is what tells the bridge poller someone is watching, so vendors
 * get polled every 15s while a subscriber exists and drop back to the idle
 * cadence when the last one unmounts. Only while the page is showing: a hidden
 * window (minimised, another tab) closes the stream, so the poller goes idle and
 * the CLIProxy reads with it; the pills keep the last snapshot, and showing the
 * page again reopens the stream: its first event is the poller's latest snapshot,
 * and when that is older than the 15 s cadence the poller reads again at once
 * (`addWatcher` in ai-usage/poller.ts), so fresh numbers follow within seconds.
 *
 * EventSource cannot send Authorization, so this is the same fetch+SSE pattern
 * as web chat: Bearer header, read the body, reconnect with backoff.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError, getAiUsage, authHeaders } from './api'

export type AiUsageSnapshot = {
  ok?: boolean
  error?: string
  accounts?: any[]
  updatedAt?: number | null
  pollIntervalSeconds?: number
  watchPollSeconds?: number
  watchers?: number
  providers?: Record<string, string>
  polling?: boolean
  type?: string
  /** Per provider, from ai-usage/pools.ts. */
  pools?: any[]
  /** CLIProxy, when set up: whether it answered the last poll. */
  proxy?: { configured: boolean; reachable?: boolean | null; error?: string | null; code?: string | null; checkedAt?: number | null }
}

type LiveState = { data: AiUsageSnapshot | null; err: string | null }

type Listener = (state: LiveState) => void

const listeners = new Set<Listener>()
let current: LiveState = { data: null, err: null }
let abort: AbortController | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let attempts = 0
let running = false

function emit() {
  for (const listener of listeners) listener(current)
}

function setState(next: LiveState) {
  current = next
  emit()
}

/**
 * A snapshot from any source (the first read, the stream, a refresh). One older than the one
 * shown is dropped: a slow first read that lands after the stream's first event would
 * otherwise put the older numbers back.
 */
function takeSnapshot(snap: AiUsageSnapshot) {
  const shown = current.data?.updatedAt
  if (typeof shown === 'number' && typeof snap?.updatedAt === 'number' && snap.updatedAt < shown) return
  setState({ data: snap, err: null })
}

/** Parse one SSE chunk that may contain a `data:` JSON line. Heartbeats (`: ping`) are ignored. */
function applyChunk(chunk: string) {
  const line = chunk.split('\n').find((entry) => entry.startsWith('data:'))
  if (!line) return
  let evt: AiUsageSnapshot
  try {
    evt = JSON.parse(line.slice(5).trim())
  } catch {
    return
  }
  if (evt?.type === 'snapshot' || Array.isArray(evt?.accounts)) { streamed += 1; takeSnapshot(evt) }
}

// Snapshots the stream has delivered, and which subscription run is current: the first read
// publishes only for the run that asked and only if the stream has said nothing since it was
// asked (the stream is the newer word, even at the same poll time: a settings reload republishes
// without polling), and a run that ended (its last subscriber gone) publishes nothing.
let streamed = 0
let runId = 0

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

// The stream has one owner: ensureStream opens it when it should be open and is not (open,
// opening, or waiting to reconnect all count as there), and closeStream closes it. Nothing
// else opens, aborts or reschedules it.
function ensureStream() {
  if (!running || hidden() || abort || reconnectTimer) return
  const mine = new AbortController()
  abort = mine
  void (async () => {
    try {
      const response = await fetch('/api/ai-usage/stream', {
        headers: authHeaders({ accept: 'text/event-stream' }),
        signal: mine.signal,
      })
      if (response.status === 401) {
        setState({ data: current.data, err: 'unauthorized' })
        return
      }
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      attempts = 0
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const chunks = buf.split('\n\n')
        buf = chunks.pop() || ''
        for (const chunk of chunks) applyChunk(chunk)
      }
      if (abort === mine) { abort = null; scheduleReconnect() }
    } catch (err: any) {
      if (err?.name === 'AbortError' || abort !== mine) return
      abort = null
      scheduleReconnect()
    }
  })()
}

function closeStream() {
  abort?.abort()
  abort = null
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
}

function scheduleReconnect() {
  if (!running || hidden() || reconnectTimer) return
  attempts += 1
  const ms = Math.min(15_000, 500 * 2 ** Math.min(attempts - 1, 5))
  reconnectTimer = setTimeout(() => { reconnectTimer = null; ensureStream() }, ms)
}

/** Hidden: close the stream (the bridge stops counting this page). Shown: open it again. */
function onVisibility() {
  if (!running) return
  if (hidden()) closeStream()
  else { attempts = 0; ensureStream() }
}

function start() {
  if (running) return
  running = true
  attempts = 0
  const run = ++runId
  const asked = streamed
  document.addEventListener('visibilitychange', onVisibility)
  void (async () => {
    // Snapshot first so a panel has numbers before the stream's first event.
    try {
      const snap = await getAiUsage()
      if (run !== runId) return
      if (streamed === asked) takeSnapshot(snap)
    } catch (err: any) {
      if (run !== runId) return
      if (err instanceof AuthError) {
        setState({ data: null, err: 'unauthorized' })
        return
      }
      setState({ data: current.data, err: err?.message || String(err) })
    }
    ensureStream()
  })()
}

function stop() {
  running = false
  runId += 1
  document.removeEventListener('visibilitychange', onVisibility)
  closeStream()
}

function subscribe(listener: Listener) {
  listeners.add(listener)
  listener(current)
  start()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) stop()
  }
}

/**
 * Subscribe to live quota while this component is mounted.
 *
 * `reloadKey` is a bump from the settings panel after a save — the poller
 * already emits a new snapshot over the stream, but we also re-GET in case
 * the stream dropped mid-edit.
 */
export function useAiUsageLive({
  onAuthError,
  enabled = true,
  reloadKey = 0,
}: {
  onAuthError?: () => void
  enabled?: boolean
  reloadKey?: number
} = {}) {
  const [data, setData] = useState<AiUsageSnapshot | null>(current.data)
  const [err, setErr] = useState<string | null>(current.err)
  const [busy, setBusy] = useState(false)
  const onAuthErrorRef = useRef(onAuthError)
  onAuthErrorRef.current = onAuthError

  useEffect(() => {
    if (!enabled) return undefined
    return subscribe(({ data: next, err: nextErr }) => {
      if (nextErr === 'unauthorized') {
        onAuthErrorRef.current?.()
        return
      }
      setData(next)
      setErr(nextErr)
    })
  }, [enabled])

  useEffect(() => {
    if (!enabled || !reloadKey) return
    void getAiUsage().then(takeSnapshot).catch(() => {})
  }, [enabled, reloadKey])

  const forceRefresh = useCallback(async (): Promise<AiUsageSnapshot | undefined> => {
    setBusy(true)
    try {
      const snapshot = await getAiUsage(true)
      takeSnapshot(snapshot)
      return snapshot
    } catch (e: any) {
      if (e instanceof AuthError) {
        onAuthError?.()
        return
      }
      const error = e?.message || String(e)
      setErr(error)
      return { ok: false, error }
    } finally {
      setBusy(false)
    }
  }, [onAuthError])

  return { data, err, busy, forceRefresh }
}
