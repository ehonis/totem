// Not part of the app: the Analytics page in the app's routing, and what its tests do with it.
import React, { useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { buildPath, parseLocation, resolveTarget, type NavTarget } from '../router'
import AnalyticsView from './AnalyticsView'
import { SECTIONS } from './sections'
import { answer, type Mode } from './testing'
import type { Report } from './report'

/** The page inside the app's own routing: an address, sections that push one, and Back. A browser lets the app draw before the page's own listener runs, so this one is first and draws at once. */
export function App({ onLeave = () => {}, onAuthError = () => {}, onAddress }: { onLeave?: (path: string) => void; onAuthError?: () => void; onAddress?: () => void }) {
  const [page, setPage] = useState(() => parseLocation(window.location as any))
  useLayoutEffect(() => {
    const back = () => flushSync(() => setPage(parseLocation(window.location as any)))
    window.addEventListener('popstate', back, true)
    return () => window.removeEventListener('popstate', back, true)
  }, [])
  const go = (target: NavTarget) => {
    const next = resolveTarget(page, target)
    const path = buildPath(next, window.location.search)
    if (next.tab !== 'analytics') return onLeave(path)
    window.history.pushState(null, '', path)
    setPage(next)
  }
  return <AnalyticsView sub={page.sub} hash={page.hash} proxy onAuthError={onAuthError} onNavigate={go} onAddress={onAddress} />
}

export const asked: string[] = []
/** Answers every section in a mode, or as `also` says for one address. */
export function bridge(mode: Mode = 'full', also: (url: string) => Report | Response | Promise<Response> | undefined = () => undefined) {
  asked.length = 0
  const fetch = vi.fn(async (input: any, init?: any) => {
    const url = String(input)
    expect(init?.method ?? 'GET').toBe('GET')
    asked.push(url)
    const own = await also(url)
    return own instanceof Response ? own : Response.json(own ?? answer(url, mode))
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}
export const open = (path: string, props = {}) => { window.history.replaceState(null, '', path); return render(<App {...props} />) }
/** A section's button, by its id or its label, opening its group first when another is open. */
export function section(name: string) {
  const { group, label } = SECTIONS.find((s) => s.id === name) ?? SECTIONS.find((s) => s.label === name)!
  const top = within(screen.getByRole('navigation', { name: 'Analytics' })).getByRole('button', { name: group })
  if (SECTIONS.filter((s) => s.group === group).length < 2) return top
  if (!top.hasAttribute('aria-current')) fireEvent.click(top)
  return within(screen.getByRole('navigation', { name: group })).getByRole('button', { name: label })
}
export const address = () => window.location.pathname + window.location.search
export const travel = (by: number) => act(async () => { window.history.go(by); await new Promise((r) => setTimeout(r, 60)) })
export const broken = () => new Response('{"error":"no"}', { status: 500 })
export const dates = () => screen.getByRole('group', { name: 'Dates' })
export const settled = () => waitFor(() => { expect(document.querySelectorAll('.an-waiting, [aria-busy="true"]')).toHaveLength(0) }, { timeout: 3000 })

/** Noon on the made-up answers' last day, in New York. Called once in each test file. */
export function atNoon() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-10T16:00:00Z') })
    localStorage.setItem('totem.analytics.tz', 'America/New_York')
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); window.history.replaceState(null, '', '/') })
}
