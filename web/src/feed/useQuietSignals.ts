// The quiet signals a card gives without a tap: seen (in the middle of the stage for
// a moment) and dwell (seconds it stood there while the page showed), sent in
// batches. Only the card on the stage counts, never the one peeking beside it: a
// digest is archived on `seen`, so that must mean he was shown it.
import { useCallback, useEffect, useRef } from 'react'
import { ApiError } from '../api'
import { sendSignals } from './api'
import { DWELL_FLUSH_MS, SEEN_MS } from './model'
import type { SignalKind } from './types'

/** Signals kept for a bridge that is not answering: about a day's deck of them. */
const HELD = 300

/** `current` is the id of the card on the stage, or null while none is (the end card, the shelf). */
export function useQuietSignals(current: string | null) {
  const seen = useRef(new Set<string>())
  const reading = useRef<{ id: string; since: number } | null>(null)
  const dwell = useRef(new Map<string, number>()) // id → ms not yet sent
  const queue = useRef<{ cardId: string; kind: SignalKind; value?: number }[]>([])
  // Every batch still on its way: a flush resolves only once the earlier ones are in,
  // so the end card never reads the bridge's numbers before a batch lands.
  const inFlight = useRef<Promise<void>>(Promise.resolve())

  const bank = useCallback(() => {
    const r = reading.current
    if (!r) return
    const t = Date.now()
    dwell.current.set(r.id, (dwell.current.get(r.id) || 0) + Math.max(0, t - r.since))
    r.since = t
  }, [])

  const flush = useCallback(() => {
    bank()
    for (const [id, ms] of dwell.current) {
      const s = Math.round(ms / 1000)
      if (s >= 1) queue.current.push({ cardId: id, kind: 'dwell', value: Math.min(s, 3600) })
    }
    dwell.current.clear()
    const batch = queue.current.splice(0, 100)
    // A digest is archived on `seen`, so a batch that never arrived goes again with the next.
    const again = (e: unknown) => { if (!(e instanceof ApiError && e.status < 500)) queue.current = [...batch, ...queue.current].slice(0, HELD) }
    const sent = batch.length ? sendSignals(batch).then(() => {}, again) : Promise.resolve()
    inFlight.current = Promise.all([inFlight.current, sent]).then(() => {})
    return inFlight.current
  }, [bank])

  // The card on the stage: read from now on while the page shows, seen after a moment.
  useEffect(() => {
    let timer = 0
    const start = () => {
      if (!current || document.visibilityState !== 'visible') return
      reading.current = { id: current, since: Date.now() }
      if (seen.current.has(current)) return
      timer = window.setTimeout(() => {
        seen.current.add(current)
        queue.current.push({ cardId: current, kind: 'seen' })
      }, SEEN_MS)
    }
    const stop = () => { window.clearTimeout(timer); bank(); reading.current = null }
    const onVisibility = () => {
      stop()
      if (document.visibilityState === 'hidden') void flush()
      else start()
    }
    start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility) }
  }, [current, bank, flush])

  useEffect(() => {
    const tick = window.setInterval(() => void flush(), DWELL_FLUSH_MS)
    return () => { window.clearInterval(tick); void flush() }
  }, [flush])

  /** One signal whose own request did not arrive. */
  const later = useCallback((cardId: string, kind: SignalKind) => { queue.current.push({ cardId, kind }) }, [])

  return { flush, later }
}
