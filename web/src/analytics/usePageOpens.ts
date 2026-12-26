import { useEffect, useRef } from 'react'
import { authHeaders } from '../api'
import { desktopChrome } from '../desktop'
import { buildPath, type Route } from '../router'
import { pageId, pageTracker } from './pages'

/** Not through api(): its writes make the page's own first reads ask twice. A lost one is not worth a retry. */
function send(page: string) {
  fetch('/api/analytics/page-opens', {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ page, client: desktopChrome() ? 'desktop' : 'web' }),
  }).catch(() => {})
}

const reloaded = () => (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload'

/** Tells the bridge which page he opened: the first one, then each he goes to. */
export function usePageOpens(route: Route, unlocked: boolean) {
  const page = pageId(buildPath(route))
  const track = useRef<ReturnType<typeof pageTracker> | null>(null)
  useEffect(() => {
    if (!unlocked) return
    // The desktop app loads its page in a hidden window at sign-in: open once he looks.
    const note = () => {
      if (document.visibilityState === 'hidden') return
      track.current ??= pageTracker(send, reloaded() ? page : null)
      track.current(page)
    }
    note()
    document.addEventListener('visibilitychange', note)
    return () => document.removeEventListener('visibilitychange', note)
  }, [page, unlocked])
}
