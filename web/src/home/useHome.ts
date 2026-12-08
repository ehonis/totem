// The Home tab's live state: status first, then /api/home/events (a snapshot, then
// deltas), with optimistic changes that put themselves back when HA refuses.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError } from '../api'
import { pushToast } from '../toast'
import { followHomeEvents, getHomeStatus } from './api'
import { applyHomeEvent, EMPTY_STATE, mergeChanged, type HomeState, type Optimistic } from './state'
import type { HomeEntity, HomeStatus } from './types'

const errorWords = (e: unknown) => (e instanceof Error ? e.message : String(e || 'failed'))

export type HomeControl = ReturnType<typeof useHome>

export function useHome({ onAuthError: onAuthErrorProp }: { onAuthError: () => void }) {
  // Held in a ref, so a caller's new function each render restarts nothing.
  const authRef = useRef(onAuthErrorProp)
  authRef.current = onAuthErrorProp
  const onAuthError = useCallback(() => authRef.current(), [])
  const [status, setStatus] = useState<HomeStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [state, setState] = useState<HomeState>(EMPTY_STATE)
  const [streamDown, setStreamDown] = useState(false)
  const down = useRef(false)
  const [generation, setGeneration] = useState(0)
  // Every change goes through here, so an optimistic change and its put-back see
  // the state as it is now, not as a render captured it.
  const current = useRef(state)
  const commit = useCallback((fn: (s: HomeState) => HomeState) => {
    const next = fn(current.current)
    if (next === current.current) return
    current.current = next
    setState(next)
  }, [])
  // The house as HA last told it, with no optimistic change in it: what a failed change puts back.
  const confirmed = useRef(state)

  const loadStatus = useCallback(() => getHomeStatus()
    .then((s) => { setStatus(s); setStatusError(null); return s })
    .catch((e) => {
      if (e instanceof AuthError) onAuthError()
      else setStatusError(errorWords(e))
      return null
    }), [onAuthError])

  useEffect(() => { void loadStatus() }, [loadStatus, generation])

  const configured = Boolean(status?.configured)
  useEffect(() => {
    if (!configured) return
    const follow = followHomeEvents((event) => {
      // Back after a drop: HA may have come or gone meanwhile, so ask again.
      if (down.current) { down.current = false; setStreamDown(false); void loadStatus() }
      confirmed.current = applyHomeEvent(confirmed.current, event)
      commit((s) => applyHomeEvent(s, event))
    }, {
      onError: (e) => {
        if (e instanceof AuthError) { onAuthError(); return }
        down.current = true
        setStreamDown(true)
      },
    })
    return () => follow.stop()
  }, [configured, commit, onAuthError, generation, loadStatus])

  const connected = state.health ? state.health.ha.ok : Boolean(status?.connected)

  // While HA is away, ask how it is every so often, for the banner's words.
  useEffect(() => {
    if (!configured || connected) return
    const timer = window.setInterval(() => void loadStatus(), 15_000)
    return () => window.clearInterval(timer)
  }, [configured, connected, loadStatus])

  /**
   * Show `make`'s change now and run `run`; if it fails, put the change back (unless
   * a live event has replaced it since) and say what failed.
   */
  const change = useCallback(async (
    make: (s: HomeState) => Optimistic,
    run: () => Promise<unknown>,
    failed: string,
    /** What the call's answer says HA now holds, folded into `confirmed` (SSE may come later, or not at all). */
    confirm?: (confirmed: HomeState, result: unknown) => HomeState,
  ): Promise<boolean> => {
    const o = make(current.current)
    commit(() => o.next)
    try {
      const result = await run() as { changed?: HomeEntity[] } | undefined
      if (result?.changed) {
        confirmed.current = mergeChanged(confirmed.current, result.changed)
        commit((s) => mergeChanged(s, result.changed!))
      }
      if (confirm) confirmed.current = confirm(confirmed.current, result)
      return true
    } catch (e) {
      if (e instanceof AuthError) { onAuthError(); return false }
      commit((s) => o.putBack(s, confirmed.current))
      pushToast(`${failed}: ${errorWords(e)}`, 'error')
      return false
    }
  }, [commit, onAuthError])

  const retry = useCallback(() => { down.current = false; setStreamDown(false); setGeneration((g) => g + 1) }, [])

  return { status, statusError, snapshot: state.snapshot, health: state.health, rings: state.rings, alarmsChanged: state.alarmsChanged ?? 0, connected, streamDown, change, retry, reloadStatus: loadStatus }
}
