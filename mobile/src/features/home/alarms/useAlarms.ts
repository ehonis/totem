// The alarms list (web/src/home/alarms/useAlarms.ts): read from the bridge, and read
// again whenever the Home stream says the alarms changed (an edit here, on the web,
// by an agent or by voice). Saves lay their answer over it at once.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { AuthError } from '../../../lib/api'
import { clearSecretStored } from '../../../lib/connection'
import type { AlarmsPayload, AlarmView } from '../../../lib/home/alarms/types'
import { listAlarms } from './api'

type Listener = (alarm: AlarmView | { removed: string }) => void
const listeners = new Set<Listener>()
/** Tell the open list what a sheet saved or deleted. */
export const announceAlarm: Listener = (change) => { for (const l of listeners) l(change) }

export function useAlarms(changed: number) {
  const [data, setData] = useState<AlarmsPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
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
      if (e instanceof AuthError) { void clearSecretStored(); return }
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => { void reload() }, [reload, changed])
  // Back in front: the stream was closed meanwhile, so the list may be old.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void reload() })
    return () => sub.remove()
  }, [reload])

  const put = useCallback((alarm: AlarmView) => {
    seq.current += 1
    setData((d) => {
      if (!d) return d
      const at = d.alarms.findIndex((a) => a.id === alarm.id)
      return { ...d, alarms: at < 0 ? [...d.alarms, alarm] : d.alarms.map((a, i) => (i === at ? alarm : a)) }
    })
  }, [])

  useEffect(() => {
    const l: Listener = (change) => {
      if ('removed' in change) {
        seq.current += 1
        setData((d) => (d ? { ...d, alarms: d.alarms.filter((a) => a.id !== change.removed) } : d))
      } else put(change)
    }
    listeners.add(l)
    return () => { listeners.delete(l) }
  }, [put])

  return { data, error, reload, put }
}

/** Whether the phone reads times on a 24-hour clock. */
export function uses24h(): boolean {
  try {
    const cycle = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle
    return cycle === 'h23' || cycle === 'h24'
  } catch { return false }
}

/** The clock, ticking each minute, so "in 8 h 15 min" stays true. */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const arm = () => { timer = setTimeout(() => { setNow(Date.now()); arm() }, 60_000 - (Date.now() % 60_000) + 50) }
    arm()
    return () => clearTimeout(timer)
  }, [])
  return now
}

const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return 'UTC' } }
/** The zone alarms ring in: Home Assistant's, else Totem's. */
export const zoneOf = (data: AlarmsPayload | null) => data?.timeZone.ha || data?.timeZone.totem || browserZone()
