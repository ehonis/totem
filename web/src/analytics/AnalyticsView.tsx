import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { NavTarget } from '../router'
import { NAV_ICONS } from '../navIcons'
import { ArrowPathIcon, Hi } from '../icons'
import { DateControl } from './DateControl'
import { Choice } from './parts'
import { rangeOf, readView, todayIn, viewQuery, type View } from './range'
import { SECTIONS } from './sections'
import { ProxyLive } from './sections/Proxy'
import { AnalyticsContext, createReports, type AnalyticsPage } from './useReport'
import './analytics.css'

const ZONE = 'totem.analytics.tz'

const savedZone = () => { try { return localStorage.getItem(ZONE) } catch { return null } }

/** Today where the owner is: in the zone the bridge last answered in, else this device's. It turns over while the page is open. */
function useToday() {
  const [zone, setZone] = useState(savedZone)
  const [today, setToday] = useState(() => todayIn(zone))
  useEffect(() => {
    const read = () => setToday(todayIn(zone))
    read()
    const timer = setInterval(read, 30_000)
    window.addEventListener('focus', read)
    return () => { clearInterval(timer); window.removeEventListener('focus', read) }
  }, [zone])
  const learn = useCallback((tz: string) => {
    if (!tz) return
    setZone(tz)
    // Storage can be full or refused; the zone still holds while the page is open.
    try { if (tz !== savedZone()) localStorage.setItem(ZONE, tz) } catch { /* asked for again next time */ }
  }, [])
  return { today, learn }
}

const MOVED = 'totem:analytics-dates'

/**
 * The dates shown are the address's and are kept nowhere else, so an entry of the history that is
 * come back to is read and never written, whoever hears of it first. Only choosing dates writes
 * the address; going to another section carries them (router.ts, buildPath).
 */
function useView(onAddress?: () => void) {
  // Under the Settings dialog the address is Settings' own: the page behind it keeps its dates.
  const last = useRef('')
  const read = () => {
    if (window.location.pathname.startsWith('/analytics')) last.current = window.location.search
    return last.current
  }
  const search = useSyncExternalStore(subscribe, read)
  const view = useMemo(() => readView(search), [search])
  const setView = useCallback((next: View) => {
    window.history.replaceState(window.history.state, '', window.location.pathname + viewQuery(next) + window.location.hash)
    window.dispatchEvent(new Event(MOVED))
    onAddress?.()
  }, [onAddress])
  return [view, setView] as const
}

function subscribe(changed: () => void) {
  window.addEventListener('popstate', changed)
  window.addEventListener(MOVED, changed)
  return () => { window.removeEventListener('popstate', changed); window.removeEventListener(MOVED, changed) }
}

export default function AnalyticsView({ sub, hash = null, proxy, onAuthError, onNavigate, onAddress }: {
  sub: string | null
  /** `live` on CLIProxy: the logins now, in place of their history. */
  hash?: string | null
  proxy: boolean
  onAuthError: () => void
  onNavigate: (target: NavTarget) => void
  /** The address has other dates now. */
  onAddress?: () => void
}) {
  const { today, learn } = useToday()
  const [view, setView] = useView(onAddress)
  const [version, setVersion] = useState(0)
  const [reports] = useState(() => createReports(learn))
  const kept = useRef(new Map<string, unknown>()).current
  const section = SECTIONS.find((s) => s.id === sub) ?? SECTIONS[0]
  const offered = SECTIONS.filter((s) => !s.proxyOnly || proxy || s === section)
  const pages = offered.filter((s) => s.group === section.group)
  const live = section.id === 'cliproxy' && hash === 'live'
  const range = useMemo(() => rangeOf(view, today), [view, today])
  const page: AnalyticsPage = { today, view, range, setView, reports, version, kept, proxy, onAuthError, onNavigate }
  return <AnalyticsContext.Provider value={page}><div className="view analytics">
    <header className="view-head">
      <h1><Hi icon={NAV_ICONS.analytics} size={21} />Analytics</h1>
      {!live && <button className="icon-btn small" aria-label="Refresh" title="Refresh" onClick={() => { reports.clear(); setVersion((n) => n + 1) }}><Hi icon={ArrowPathIcon} size={16} /></button>}
    </header>
    <nav className="an-nav" aria-label="Analytics">
      {offered.filter((s, i) => offered.findIndex((o) => o.group === s.group) === i).map(({ id, group }) =>
        <button key={group} aria-current={group !== section.group ? undefined : pages.length > 1 ? 'true' : 'page'} onClick={() => onNavigate({ tab: 'analytics', sub: id })}>{group}</button>)}
    </nav>
    {pages.length > 1 && <nav className="an-pages" aria-label={section.group}>
      {pages.map(({ id, label }) => <button key={id} aria-current={section.id === id ? 'page' : undefined} onClick={() => onNavigate({ tab: 'analytics', sub: id })}>{label}</button>)}
    </nav>}
    {section.id === 'cliproxy' && <div className="an-bar"><Choice name="CLIProxy" value={live ? 'live' : 'history'} options={[['history', 'History'], ['live', 'Live and forecast']]}
      onChange={(to) => onNavigate({ tab: 'analytics', sub: 'cliproxy', hash: to === 'live' ? 'live' : null })} /></div>}
    {live ? <ProxyLive /> : <div className="an-body">
      <DateControl />
      <section.Section key={section.id} />
    </div>}
  </div></AnalyticsContext.Provider>
}
