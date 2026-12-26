// Whether the rail offers the Feed: one cheap status call once signed in, again
// after Settings → Feed saves. /feed works either way and explains itself.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError } from '../api'
import { FEED_SETTINGS_SAVED, getFeedStatus } from './api'

/** The tabs with the Feed after `after` when it is on, without it otherwise. */
export function withFeedTab<T extends { id: string }>(tabs: T[], enabled: boolean, feed: T, after = 'productivity'): T[] {
  if (!enabled) return tabs
  const at = tabs.findIndex((t) => t.id === after)
  return at < 0 ? [...tabs, feed] : [...tabs.slice(0, at + 1), feed, ...tabs.slice(at + 1)]
}

export function useFeedStatus(unlocked: boolean, onAuthError: () => void) {
  const [enabled, setEnabled] = useState(false)
  const auth = useRef(onAuthError)
  auth.current = onAuthError
  const refresh = useCallback(() => getFeedStatus()
    .then((s) => setEnabled(Boolean(s.enabled)))
    // A bridge too old to know the route: no Feed on the rail.
    .catch((e) => { if (e instanceof AuthError) auth.current() }), [])
  useEffect(() => {
    if (!unlocked) return
    void refresh()
    const saved = () => void refresh()
    window.addEventListener(FEED_SETTINGS_SAVED, saved)
    return () => window.removeEventListener(FEED_SETTINGS_SAVED, saved)
  }, [unlocked, refresh])
  return { enabled, refresh }
}
