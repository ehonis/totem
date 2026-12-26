import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, AuthError, getJSON } from '../api'
import type { NavTarget } from '../router'
import { addDays, type Range, type View } from './range'
import { paint, refusal, uncompared, type Report } from './report'

/** How long an answer is shown again without asking: a range that is over changes rarely. One with days refused is asked for again each time. */
const FRESH = { running: 60_000, over: 10 * 60_000 }
const KEPT = 80
/** The most days asked of GitHub without a press: it allows 30 searches a minute, which the Dev page needs too. */
export const GITHUB_DAYS = 31
/** Stepping back a month at a time asks for the month it stops on, not for each one passed. */
const SETTLE = 160

/** The page's answers, so a section or a range seen a moment ago is drawn at once. */
export function createReports(learn: (tz: string) => void) {
  const kept = new Map<string, { report: Report; at: number }>()
  const asking = new Map<string, Promise<Report>>()
  return {
    peek(url: string) {
      const entry = kept.get(url)
      if (!entry) return null
      return { report: entry.report, fresh: !refusal(entry.report) && Date.now() - entry.at < (entry.report.range.partial ? FRESH.running : FRESH.over) }
    },
    ask(url: string): Promise<Report> {
      const already = asking.get(url)
      if (already) return already
      const asked = getJSON<Report>(url).then((report) => {
        learn(report.range.tz)
        if (asking.get(url) !== asked) return report
        kept.delete(url)
        kept.set(url, { report, at: Date.now() })
        if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
        return report
      }).finally(() => { if (asking.get(url) === asked) asking.delete(url) })
      asking.set(url, asked)
      return asked
    },
    clear() { kept.clear(); asking.clear() },
  }
}

export interface AnalyticsPage {
  /** Today where the owner is. */
  today: string
  view: View
  range: Range
  setView: (view: View) => void
  reports: ReturnType<typeof createReports>
  /** Goes up when the owner asks for everything again. */
  version: number
  /** What a section's controls are set to, held while another section is open. */
  kept: Map<string, unknown>
  proxy: boolean
  onAuthError: () => void
  onNavigate: (target: NavTarget) => void
}

export const AnalyticsContext = createContext<AnalyticsPage | null>(null)
export const useAnalytics = () => useContext(AnalyticsContext)!

/** State that outlives its section while the page is open: a filter, a sort, a selected tool. */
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

export interface Loaded {
  report: Report | null
  /** The report is for other dates than the ones asked for, which are still loading. */
  stale: boolean
  /** Asking, whether or not there is something to show meanwhile. */
  loading: boolean
  failed: boolean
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
export function useReport(section: string, { params = '', enabled = true, range: own, compare: ownCompare, either = false }: Asking = {}): Loaded {
  const page = useAnalytics()
  const { reports, version, today, onAuthError } = page
  const { from, to } = own ?? page.range
  const compare = ownCompare ?? page.view.compare
  const address = (compared: boolean) => `/api/analytics/${section}?from=${from}&to=${to}${compared ? '&compare=previous' : ''}${params}`
  const other = either ? reports.peek(address(!compare)) : null
  const mine = reports.peek(address(compare))
  const url = address(other && !mine?.fresh && (other.fresh || (!enabled && !mine)) ? !compare : compare)
  const [state, set] = useState<{ url: string; report: Report | null; failed: boolean; asking: boolean }>(() => ({ url, report: reports.peek(url)?.report ?? null, failed: false, asking: false }))
  const [attempt, again] = useState(0)
  const asked = useRef(false)
  const pressed = useRef<string | null>(null)

  useEffect(() => {
    const ask = enabled || pressed.current === url
    pressed.current = null
    const kept = reports.peek(url)
    if (kept) set({ url, report: kept.report, failed: false, asking: ask && !kept.fresh })
    else if (!ask && either) set({ url, report: null, failed: false, asking: false })
    if (!ask) return
    if (kept?.fresh) return
    let live = true
    if (!kept) set((s) => ({ ...s, asking: true }))
    const load = () => {
      asked.current = true
      reports.ask(url).then(
        (report) => { if (live) set({ url, report, failed: false, asking: false }) },
        (error) => {
          if (!live) return
          if (error instanceof AuthError) return onAuthError()
          // A device ahead of the owner's time zone calls tomorrow today, which the bridge refuses.
          // Yesterday it will answer for, and every answer names the zone (reports' learn).
          if (error instanceof ApiError && error.status === 400 && to === today) {
            const day = addDays(today, -1)
            reports.ask(`/api/analytics/${section}?from=${day}&to=${day}${params}`).catch(() => {})
          }
          // Figures for other dates are not shown under these; ones for these dates stay.
          set((s) => ({ url, report: s.url === url ? s.report : null, failed: true, asking: false }))
        },
      )
    }
    if (kept || !asked.current) { load(); return () => { live = false } }
    const timer = setTimeout(load, SETTLE)
    return () => { live = false; clearTimeout(timer) }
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
    retry: () => { pressed.current = url; set((s) => ({ ...s, failed: false })); again((n) => n + 1) },
  }
}

export const isIn = (s: Loaded) => s.failed || (!!s.report && !s.stale)

/** How long an answer that does not come holds up the slow one after it. */
const PATIENCE = 3000

/** Whether the slow answer can be asked for: once these are in, or the ones that aren't have had their time. */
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
