// The alarms list, read from the bridge and read again whenever the live stream says
// the alarms changed (an edit here, on the phone, by an agent or by voice).
import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthError } from '../../api'
import { listAlarms } from './api'
import type { AlarmsPayload, AlarmView } from './types'

export function useAlarms({ changed, onAuthError }: { changed: number; onAuthError: () => void }) {
  const [data, setData] = useState<AlarmsPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const auth = useRef(onAuthError)
  auth.current = onAuthError
  // Only the latest read lands: a slow answer never overwrites a newer one.
  const seq = useRef(0)

  const reload = useCallback(async () => {
    const mine = ++seq.current
    try {
      const next = await listAlarms()
      if (mine !== seq.current) return
      setData(next)
      setError(null)
    } catch (e) {
      if (mine !== seq.current) return
      if (e instanceof AuthError) { auth.current(); return }
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => { void reload() }, [reload, changed])
  // Back on the tab after a while: rings and edits may have happened meanwhile.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') void reload() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [reload])

  /** Lay one saved alarm over the list now, before the stream's re-read. */
  const put = useCallback((alarm: AlarmView) => {
    seq.current += 1
    setData((d) => {
      if (!d) return d
      const at = d.alarms.findIndex((a) => a.id === alarm.id)
      const alarms = at < 0 ? [...d.alarms, alarm] : d.alarms.map((a, i) => (i === at ? alarm : a))
      return { ...d, alarms }
    })
  }, [])
  const drop = useCallback((id: string) => {
    seq.current += 1
    setData((d) => (d ? { ...d, alarms: d.alarms.filter((a) => a.id !== id) } : d))
  }, [])

  return { data, error, reload, put, drop }
}

/** Whether this browser reads times on a 24-hour clock. */
export function uses24h(): boolean {
  try {
    const cycle = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle
    return cycle === 'h23' || cycle === 'h24'
  } catch { return false }
}

/** The clock, ticking each minute, so "in 8 h 15 min" stays true while the page is open. */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    let timer = 0
    const arm = () => { timer = window.setTimeout(() => { setNow(Date.now()); arm() }, 60_000 - (Date.now() % 60_000) + 50) }
    arm()
    return () => window.clearTimeout(timer)
  }, [])
  return now
}
