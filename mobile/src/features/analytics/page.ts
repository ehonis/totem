// What every part of the Analytics page shares: the dates, the answers in hand, and how one
// section is asked for. web/src/analytics/useReport.ts is the same thing for the dashboard.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { AuthError, clearSecret, getJSON, isAccountChanged } from '../../lib/api'
import { getBaseUrl } from '../../lib/connection'
import { addDays, todayIn, type Range, type View } from '../../lib/analytics/range'
import { paint, uncompared, type Report } from '../../lib/analytics/report'
import type { NavTarget } from '../../shell/routes'
import { FIRST_SECTIONS, findSections, keptList, listToKeep, type PageId } from './catalog'
import type { createReports } from './reports'

/** The most days asked of GitHub without a press: it allows 30 searches a minute, which the Dev page needs too. */
export const GITHUB_DAYS = 31
/** Stepping back a month at a time asks for the month it stops on, not for each one passed. */
const SETTLE = 160

/** A section's answer is never one stored on the phone: figures for days still running would read as current. */
export const read = (url: string) => getJSON<any>(url, { stored: false, deadlineMs: 45_000 })

export interface AnalyticsPage {
  /** Today where the owner is. */
  today: string
  view: View
  range: Range
  setView: (view: View) => void
  reports: ReturnType<typeof createReports>
  /** Goes up when everything is to be looked at again. */
  version: number
  /** What a page's controls are set to, held while another page is open. */
  kept: Map<string, unknown>
  proxy: boolean
  has: (section: string) => boolean
  open: (page: PageId) => void
  onNavigate: (target: NavTarget) => void
}

export const AnalyticsContext = createContext<AnalyticsPage | null>(null)
export const useAnalytics = () => useContext(AnalyticsContext)!

/** State that outlives its page while Analytics is open: a filter, a sort. */
export function useKept<T>(name: string, initial: T): [T, (next: T) => void] {
  const { kept } = useAnalytics()
  const [value, set] = useState<T>(() => kept.has(name) ? kept.get(name) as T : initial)
  return [value, useCallback((next: T) => { kept.set(name, next); set(next) }, [kept, name])]
}

/** A hue for each id, the same one for as long as the page is open. */
export function useHues(name: string, ids: string[]) {
  const { kept } = useAnalytics()
  const key = `hues ${name}`
  const hues = paint((kept.get(key) as Map<string, string>) ?? new Map(), ids)
  useEffect(() => { kept.set(key, new Map([...((kept.get(key) as Map<string, string>) ?? []), ...hues])) })
  return hues
}

const ZONE = 'totem.analytics.tz'
const stored = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
// Storage can be full; what was learned still holds while the page is open.
const store = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* learned again next time */ } }

/** Today in the zone the bridge last answered in, else this phone's. It turns over while the page is open, and when the app comes back. */
export function useToday(active: boolean) {
  const [zone, setZone] = useState(() => stored(ZONE))
  const [today, setToday] = useState(() => todayIn(zone))
  useEffect(() => {
    if (!active) return
    const look = () => setToday(todayIn(zone))
    look()
    const timer = setInterval(look, 30_000)
    const back = AppState.addEventListener('change', (state) => { if (state === 'active') look() })
    return () => { clearInterval(timer); back.remove() }
  }, [zone, active])
  const learn = useCallback((tz: string) => { if (tz) { setZone(tz); if (tz !== stored(ZONE)) store(ZONE, tz) } }, [])
  return { today, learn }
}

const SECTIONS = 'totem.analytics.sections'

/**
 * What this bridge can answer, remembered so the page opens at once and asked again each time it
 * comes into view, since a bridge is updated. Null only before the first answer. A bridge out of
 * reach is taken to have everything: each page then says it did not load, and offers another try.
 */
export function useSections(active: boolean, version: number) {
  const [sections, set] = useState<ReadonlySet<string> | null>(() => { const list = keptList(stored(SECTIONS), getBaseUrl()); return list && new Set(list) })
  const [asking, setAsking] = useState(false)
  const live = useRef(true)
  const busy = useRef(false)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  /** Asks the bridge, once at a time however many reports wonder. */
  const ask = useCallback(() => {
    if (busy.current) return
    busy.current = true
    setAsking(true)
    findSections(read, todayIn(stored(ZONE))).then((list) => {
      if (!live.current) return
      store(SECTIONS, listToKeep(getBaseUrl(), list))
      set((had) => had && had.size === list.length && list.every((s) => had.has(s)) ? had : new Set(list))
    }, (error) => {
      if (!live.current || isAccountChanged(error)) return
      if (error instanceof AuthError) return clearSecret()
      set((had) => had?.size ? had : new Set(FIRST_SECTIONS))
    }).finally(() => { busy.current = false; if (live.current) setAsking(false) })
  }, [])
  useEffect(() => { if (active) ask() }, [active, version, ask])
  return { sections, asking, ask }
}

export interface Loaded {
  report: Report | null
  /** The report is for other dates than the ones asked for, which are still loading. */
  stale: boolean
  /** Asking, whether or not there is something to show meanwhile. */
  loading: boolean
  failed: boolean
  /** The bridge has no such section: there is nothing to show, not even that it failed. */
  absent: boolean
  retry: () => void
}

interface Asking {
  params?: string
  /** Without it nothing is asked for, except by `retry`; an answer already in hand is still given. */
  enabled?: boolean
  range?: { from: string; to: string }
  compare?: boolean
  /** An answer in hand that was compared the other way does as well. */
  either?: boolean
}

/** One section's answer for the page's dates, or for dates of its own. */
export function useReport(section: string, { params = '', enabled: wanted = true, range: own, compare: ownCompare, either = false }: Asking = {}): Loaded {
  const page = useAnalytics()
  const { reports, version, today, has } = page
  const absent = !has(section)
  const enabled = wanted && !absent
  const { from, to } = own ?? page.range
  const compare = ownCompare ?? page.view.compare
  const address = (compared: boolean) => `/api/analytics/${section}?from=${from}&to=${to}${compared ? '&compare=previous' : ''}${params}`
  const other = either ? reports.peek(address(!compare)) : null
  const mine = reports.peek(address(compare))
  const url = address(other && !mine?.fresh && (other.fresh || (!enabled && !mine)) ? !compare : compare)
  const [state, set] = useState<{ url: string; report: Report | null; failed: boolean; asking: boolean }>(() => ({ url, report: reports.peek(url)?.report ?? null, failed: false, asking: false }))
  const [attempt, again] = useState(0)
  const asked = useRef<string | null>(null)
  const pressed = useRef<string | null>(null)

  useEffect(() => {
    const ask = enabled || (pressed.current === url && !absent)
    pressed.current = null
    const kept = reports.peek(url)
    if (kept) set({ url, report: kept.report, failed: false, asking: ask && !kept.fresh })
    else if (!ask && either) set({ url, report: null, failed: false, asking: false })
    if (!ask || kept?.fresh) return
    let live = true
    if (!kept) set((s) => ({ ...s, asking: true }))
    const load = () => {
      asked.current = url
      reports.ask(url).then(
        (report) => { if (live) set({ url, report, failed: false, asking: false }) },
        (error) => {
          if (!live || isAccountChanged(error)) return
          if (error instanceof AuthError) return clearSecret()
          // A phone ahead of the owner's time zone calls tomorrow today, which the bridge refuses.
          // Yesterday it will answer for, and every answer names the zone (reports' learn).
          if (error?.status === 400 && to === today) {
            const day = addDays(today, -1)
            reports.ask(`/api/analytics/${section}?from=${day}&to=${day}${params}`).catch(() => {})
          }
          // Figures for other dates are not shown under these; ones for these dates stay.
          set((s) => ({ url, report: s.url === url ? s.report : null, failed: true, asking: false }))
        },
      )
    }
    // Only a change of dates waits: another try, a refresh or the first question does not.
    if (kept || !asked.current || asked.current === url) { load(); return () => { live = false } }
    const timer = setTimeout(load, SETTLE)
    return () => { live = false; clearTimeout(timer) }
    // Everything else it reads is told by these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, enabled, attempt, version])

  const current = state.url === url
  // With Compare off, an answer that was compared is shown without its changes.
  const report = useMemo(() => state.report && !page.view.compare ? uncompared(state.report) : state.report, [state.report, page.view.compare])
  const failed = current && state.failed
  return {
    report,
    stale: !!state.report && !current,
    loading: state.asking || (enabled && !failed && (!current || !state.report)),
    failed,
    absent,
    retry: () => { pressed.current = url; set((s) => ({ ...s, failed: false })); again((n) => n + 1) },
  }
}

export const isIn = (s: Loaded) => s.absent || s.failed || (!!s.report && !s.stale)

/** How long an answer that does not come holds up the slow one after it. */
const PATIENCE = 3000

/** Whether the slow answer can be asked for: once these are in, or the ones that aren't have had their time. The bridge works out one at a time. */
export function useTurn(...first: Loaded[]) {
  const { range: { from, to }, view: { compare } } = useAnalytics()
  const asking = `${from} ${to} ${compare}`
  const [given, giveUp] = useState('')
  const ready = first.every(isIn)
  useEffect(() => {
    if (ready) return
    const timer = setTimeout(() => giveUp(asking), PATIENCE)
    return () => clearTimeout(timer)
  }, [ready, asking])
  return ready || given === asking
}
