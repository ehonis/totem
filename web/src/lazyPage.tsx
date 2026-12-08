// Pages loaded on demand, so the first paint carries the shell and the chat, not
// every page's code (#385). Each page is fetched the first time it is drawn or
// preloaded, whichever comes first; App preloads them all once the window is idle
// (preloadPages), so a rail click almost never waits on the network.
//
// Unlike a bare React.lazy, a page whose module has already arrived renders at
// once, with no Suspense round trip: a lazy component always suspends on its first
// render, even with the module in hand, which would draw one empty frame on every
// first visit. Each mounted page keeps the component it mounted with, so the
// module landing mid-visit never swaps the element type (a remount would lose the
// page's state).
import React, { Component, Suspense, createElement, useRef, type ComponentType, type ReactNode } from 'react'
import { hasUnsentText } from './newBuild'
import { downloadActive, downloads } from './downloads'
import { tracked } from './pageLoads'

type Loader<P> = () => Promise<{ default: ComponentType<P> }>

/** A page's code could not be fetched; anything else a page throws is not caught here. */
export class PageLoadError extends Error {
  constructor(readonly reason: unknown) {
    super(`page failed to load: ${(reason as Error)?.message || reason}`)
    this.name = 'PageLoadError'
  }
}

export interface LazyPage<P> {
  (props: P): ReactNode
  /** Starts the fetch (once); resolves when the page can render without waiting. */
  preload: () => Promise<void>
  /** Whether the module is in hand. */
  loaded: () => boolean
}

export interface LazyPageOptions<P> {
  /**
   * Where the "could not be loaded" line goes, for a page that is not drawn inside
   * the page column (Settings is a dialog, the terminal a panel of the shell's grid):
   * given the page's props and the line, returns the frame it sits in.
   */
  failed?: (props: P, message: ReactNode) => ReactNode
}

export function lazyPage<P extends object>(load: Loader<P>, { failed }: LazyPageOptions<P> = {}): LazyPage<P> {
  let mod: ComponentType<P> | null = null
  let pending: Promise<void> | null = null
  // A failed fetch is not tried again here: Chromium (WebView2 too) and the spec's
  // module map keep a failed dynamic import for the page's life, so a second
  // import() of the same chunk fails without a request. Reload is the way back,
  // which is why idle preloads wait while the window is hidden or offline.
  const preload = () => (pending ??= tracked(load()).then(
    (m) => { mod = m.default },
    (e) => { throw new PageLoadError(e) },
  ))
  const Lazy = React.lazy(() => preload().then(() => ({ default: mod! })))
  function Page(props: P) {
    const component = useRef<ComponentType<P>>(mod ?? (Lazy as unknown as ComponentType<P>)).current
    const frame = failed ? (message: ReactNode) => failed(props, message) : undefined
    return createElement(PageBoundary, { frame }, createElement(Suspense, { fallback: null }, createElement(component, props)))
  }
  return Object.assign(Page, { preload, loaded: () => mod !== null })
}

/** Reloads the window, but asks first if that would throw away typed text or a download. */
export function reloadWindow(): void {
  if ((hasUnsentText() || downloads.getSnapshot().some(downloadActive))
    && !window.confirm('Reload Totem? Text you have not sent and downloads in progress will be lost.')) return
  location.reload()
}

/** The line a page that could not be fetched shows in its place. */
export function PageLoadFailed() {
  return (
    <div className="page-load-failed" role="alert" style={{ padding: 24, color: 'var(--muted)' }}>
      <p style={{ marginBottom: 12 }}>This page could not be loaded. Check the connection, or reload: Totem may have been updated.</p>
      <button type="button" className="btn" onClick={reloadWindow}>Reload</button>
    </div>
  )
}

// A page whose code could not be fetched (the connection dropped, or a build more
// than a week old asks for files since pruned): say so in the page's place instead
// of a blank window.
// Only that: an error from the page's own code goes on up as it always did.
class PageBoundary extends Component<{ children?: ReactNode; frame?: (message: ReactNode) => ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null }
  static getDerivedStateFromError(error: unknown) { return { error } }
  render() {
    if (!this.state.error) return this.props.children
    if (!(this.state.error instanceof PageLoadError)) throw this.state.error
    const message = <PageLoadFailed />
    return this.props.frame ? this.props.frame(message) : message
  }
}

/**
 * Preloads `pages` one at a time while the window is idle, starting after `delayMs`.
 * Returns a cancel function. Failures are left for the page's own first visit.
 *
 * Never while the window is hidden or the browser says it is offline: a fetch that
 * fails then (a laptop waking from sleep before its network) poisons that page
 * until a reload (see lazyPage). It carries on once the window shows and is online.
 */
export function preloadPages(pages: Array<{ preload: () => Promise<void> }>, delayMs = 1500): () => void {
  let cancelled = false
  let handle = 0
  let waiting: (() => void) | null = null
  const ready = () => document.visibilityState !== 'hidden' && navigator.onLine !== false
  const whenReady = (fn: () => void) => {
    if (ready()) return fn()
    waiting = () => { if (!ready()) return; stopWaiting(); fn() }
    document.addEventListener('visibilitychange', waiting)
    window.addEventListener('online', waiting)
  }
  const stopWaiting = () => {
    if (!waiting) return
    document.removeEventListener('visibilitychange', waiting)
    window.removeEventListener('online', waiting)
    waiting = null
  }
  const idle = (fn: () => void) => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    handle = w.requestIdleCallback ? w.requestIdleCallback(fn, { timeout: 5000 }) : window.setTimeout(fn, 50)
  }
  const next = (i: number) => {
    if (cancelled || i >= pages.length) return
    idle(() => whenReady(() => {
      if (cancelled) return
      pages[i].preload().catch(() => {}).finally(() => next(i + 1))
    }))
  }
  const start = window.setTimeout(() => next(0), delayMs)
  return () => {
    cancelled = true
    stopWaiting()
    window.clearTimeout(start)
    const w = window as Window & { cancelIdleCallback?: (h: number) => void }
    if (w.cancelIdleCallback) w.cancelIdleCallback(handle); else window.clearTimeout(handle)
  }
}
