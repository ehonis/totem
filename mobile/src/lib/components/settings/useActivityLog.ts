import { useCallback, useEffect, useRef, useState } from 'react'
import { readLog, readOlder, type LogPage, type LogQuery, type LogState } from './activityLog'

// The activity log a pane shows, refreshed while it is on screen. The app holds the same
// bytes (mobile/src/lib/components/settings/useActivityLog.ts).

const REFRESH_MS = 15_000

export function useActivityLog(read: (params: Record<string, string | number>) => Promise<LogPage>, query: LogQuery, active: boolean, onFail: (e: unknown) => string) {
  const key = JSON.stringify(query)
  const [shown, setShown] = useState<{ key: string; log: LogState } | null>(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState<'' | 'newest' | 'older'>('')
  // What the reads of one query share. A new query starts a new one, so a slow answer to the
  // last question is dropped and holds nothing up.
  const session = useRef<{ key: string; log: LogState | null; queue: Promise<void> }>({ key: '', log: null, queue: Promise.resolve() })
  const latest = useRef({ read, query, onFail })
  latest.current = { read, query, onFail }

  const run = useCallback((kind: 'newest' | 'older') => {
    const mine = session.current
    const next = mine.queue.then(async () => {
      if (mine !== session.current) return
      setReading(kind)
      try {
        const now = latest.current
        const log = kind === 'older' && mine.log ? await readOlder(now.read, now.query, mine.log) : await readLog(now.read, now.query, mine.log)
        if (mine !== session.current) return
        mine.log = log
        setShown({ key: mine.key, log })
        setError('')
      } catch (e) {
        if (mine === session.current) setError(latest.current.onFail(e))
      } finally {
        if (mine === session.current) setReading('')
      }
    })
    mine.queue = next
    return next
  }, [])

  useEffect(() => {
    if (session.current.key !== key) {
      session.current = { key, log: null, queue: Promise.resolve() }
      setError('')
    }
    if (!active) return
    void run('newest')
    const t = setInterval(() => void run('newest'), REFRESH_MS)
    return () => clearInterval(t)
  }, [key, active, run])

  const refresh = useCallback(() => run('newest'), [run])
  const loadOlder = useCallback(() => run('older'), [run])
  return {
    log: shown?.key === key ? shown.log : null,
    error,
    loadingOlder: reading === 'older',
    refresh,
    loadOlder,
  }
}
