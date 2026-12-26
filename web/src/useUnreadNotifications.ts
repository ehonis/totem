import { useEffect, useState } from 'react'
import { getUnreadNotificationCount } from './push'

// The dot on the bell (and on the rail's More). Polled rather than pushed: the count only
// changes when the bridge raises something, and a minute late on a dot is not a
// failure worth a socket. It reads the count alone (GET /api/push/unread), not the
// bell's history, and not while the page is hidden; showing the page reads it when the
// last read is a minute old or more (a hidden window's timers may not fire at all).
// Opening or closing the bell reads it again too.
export const UNREAD_POLL_MS = 60_000

export function useUnreadNotifications(bellOpen: boolean): number {
  const [unread, setUnread] = useState(0)
  useEffect(() => {
    let alive = true
    let readAt = 0
    const read = () => {
      readAt = Date.now()
      getUnreadNotificationCount()
        .then((data) => { if (alive && typeof data?.unread === 'number') setUnread(data.unread) })
        .catch(() => { /* the bell is not worth an error screen */ })
    }
    const tick = () => { if (document.visibilityState !== 'hidden') read() }
    const onShow = () => { if (document.visibilityState !== 'hidden' && Date.now() - readAt >= UNREAD_POLL_MS) read() }
    read()
    const timer = setInterval(tick, UNREAD_POLL_MS)
    document.addEventListener('visibilitychange', onShow)
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', onShow) }
  }, [bellOpen])
  return unread
}
