// Every page but the chat, loaded on demand (lazyPage.tsx). The chat, the shell and
// the chats panel stay in the first bundle; so does anything a page shares with
// them. A page added to the rail is added here, and drawn through PAGES in App.tsx:
// a static import of a page module anywhere in the first bundle pulls it (and
// everything it imports) back into the first paint.
import { createElement } from 'react'
import { lazyPage } from './lazyPage'
import { SettingsLoadFailed, TerminalLoadFailed } from './pageFallbacks'
import { getSettings } from './settings'
import { parseLocation, toRoute } from './router'

export { preloadPages } from './lazyPage'

export const PAGES = {
  overview: lazyPage(() => import('./components/OverviewView')),
  productivity: lazyPage(() => import('./components/ProductivityView')),
  search: lazyPage(() => import('./components/SearchView')),
  totems: lazyPage(() => import('./components/TotemsView')),
  // Settings is a dialog and the terminal a grid track of the shell, so a failed load draws in their frames.
  settings: lazyPage(() => import('./components/SettingsView'), {
    failed: (p, message) => createElement(SettingsLoadFailed, { onClose: p.onClose, narrow: p.narrow }, message),
  }),
  dev: lazyPage(() => import('./components/DevView')),
  fleet: lazyPage(() => import('./fleet/FleetView')),
  brain: lazyPage(() => import('./components/BrainView')),
  home: lazyPage(() => import('./home/HomeView')),
  feed: lazyPage(() => import('./feed/FeedView')),
  money: lazyPage(() => import('./finance/MoneyView')),
  analytics: lazyPage(() => import('./analytics/AnalyticsView')),
  messages: lazyPage(() => import('./messages/MessagesView')),
  screen: lazyPage(() => import('./screen/ScreenView')),
  terminal: lazyPage(() => import('./components/TerminalPanel'), {
    failed: (p, message) => createElement(TerminalLoadFailed, { onClose: p.onClose }, message),
  }),
}

/** In the order a rail click is likeliest; App preloads them on idle after the first paint. */
export const PRELOAD_ORDER = ['overview', 'productivity', 'search', 'totems', 'settings', 'dev', 'fleet', 'brain', 'home', 'feed', 'money', 'analytics', 'messages', 'screen'] as const

/**
 * Starts fetching the page this load opens on (and, under Settings, the page the
 * dialog is drawn over) before React renders, so its chunk arrives alongside the
 * sign-in check rather than after it.
 */
export function preloadLanding(loc: Location = window.location): void {
  const landing = getSettings().landingTab
  const route = parseLocation(loc, landing)
  const tabs = route.tab === 'settings' ? ['settings', toRoute(landing || 'overview').tab] : [route.tab]
  for (const tab of tabs) {
    const page = (PAGES as Record<string, { preload: () => Promise<void> }>)[tab]
    page?.preload().catch(() => {})
  }
}
