// Whether the rail offers Home: one cheap status call once signed in, again after
// any Settings save (the Home Assistant row is one), and a few seconds later, since
// a save reconnects in the background. /home works either way and explains itself.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError } from '../api'
import { INTEGRATIONS_SAVED } from '../cliproxy/api'
import { getHomeStatus } from './api'
import type { HomeStatus } from './types'

/** The tabs with Home in them when Home Assistant is set up, without it otherwise. */
export function withHomeTab<T extends { id: string }>(tabs: T[], status: Pick<HomeStatus, 'configured'> | null, home: T, after = 'fleet'): T[] {
  if (!status?.configured) return tabs
  const at = tabs.findIndex((t) => t.id === after)
  return at < 0 ? [...tabs, home] : [...tabs.slice(0, at + 1), home, ...tabs.slice(at + 1)]
}

export function useHomeStatus(unlocked: boolean, onAuthError: () => void) {
  const [status, setStatus] = useState<HomeStatus | null>(null)
  const auth = useRef(onAuthError)
  auth.current = onAuthError
  const refresh = useCallback(() => getHomeStatus()
    .then((s) => setStatus(s))
    // A bridge too old to know the route: no Home on the rail.
    .catch((e) => { if (e instanceof AuthError) auth.current() }), [])
  useEffect(() => {
    if (!unlocked) return
    void refresh()
    let later = 0
    const saved = () => { void refresh(); window.clearTimeout(later); later = window.setTimeout(() => void refresh(), 3000) }
    window.addEventListener(INTEGRATIONS_SAVED, saved)
    return () => { window.removeEventListener(INTEGRATIONS_SAVED, saved); window.clearTimeout(later) }
  }, [unlocked, refresh])
  return { status, configured: Boolean(status?.configured), refresh }
}
