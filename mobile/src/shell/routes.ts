// Where each dashboard tab and Productivity tool lives in the app, decided
// without touching the router so it can be tested on its own (routes.test.ts).
// nav.ts turns the answer into a navigation.
import { settingsLanding } from '../features/settings/paneRoutes.ts'

/** What a link to Analytics says of its dates, by the web address's names (lib/analytics/range.ts viewQuery). */
export const DATE_PARAMS = ['range', 'on', 'from', 'to', 'compare'] as const
export type DateParams = Partial<Record<(typeof DATE_PARAMS)[number], string>>

/** Only the date params of a link. */
export const dateParams = (get: (name: string) => string | null | undefined): DateParams =>
  Object.fromEntries(DATE_PARAMS.flatMap((name) => { const value = get(name); return value ? [[name, value]] : [] }))

/** The web's tab ids (router.ts TAB_IDS) to app routes. */
export const TAB_ROUTES = {
  overview: '/',
  search: '/search',
  totems: '/totems',
  chat: '/chat',
  productivity: '/productivity',
  inbox: '/inbox',
  fleet: '/fleet',
  home: '/home',
  feed: '/feed',
  money: '/money',
  analytics: '/analytics',
  cliproxy: '/cliproxy',
  brain: '/brain',
  settings: '/settings',
} as const

export type TabId = keyof typeof TAB_ROUTES

/** web/src/router.ts PRODUCTIVITY_APPS, in its order. Each is its own page at /productivity/<id>. */
export const PRODUCTIVITY_APPS = ['todos', 'calendar', 'habits', 'lists'] as const
export type ProductivityApp = (typeof PRODUCTIVITY_APPS)[number]

/** Tools the app used to have: their links, notifications and saved start pages open Productivity. */
const RETIRED_APPS: readonly string[] = ['goals', 'recs', 'journal']
export const isRetiredApp = (id: unknown): boolean => typeof id === 'string' && RETIRED_APPS.includes(id)

/** Each tool's page title. The ids stay the web's ("todos"); the label is what the owner reads. */
export const TOOL_LABELS: Record<ProductivityApp, string> = {
  todos: 'Tasks',
  calendar: 'Calendar',
  habits: 'Habits',
  lists: 'Lists',
}

export const isProductivityApp = (id: unknown): id is ProductivityApp =>
  typeof id === 'string' && (PRODUCTIVITY_APPS as readonly string[]).includes(id)

/** A tool's page, or the Productivity hub for no tool (or one the app doesn't have). */
export const productivityPath = (app?: string | null): string =>
  isProductivityApp(app) ? `/productivity/${app}` : '/productivity'

export type NavTarget = string | { tab?: string; app?: string | null; sub?: string | null; hash?: string | null; dates?: DateParams }

/** A drawer page, navigated to (an existing one is focused, not stacked). */
export type NavRoute = { pathname: string; params?: Record<string, string> }

/**
 * The web's navigate() target, as an app route: a tab id, a Productivity tool id
 * ("todos"), or a partial route. Ported code that calls onNavigate('calendar'),
 * the landing-tab preference and notification links all come through here.
 */
export function resolveNav(target: NavTarget): NavRoute {
  const t = typeof target === 'string' ? { tab: target } : target || {}
  const tab = t.tab || 'overview'
  if (isProductivityApp(tab)) return { pathname: productivityPath(tab) }
  if (isRetiredApp(tab)) return { pathname: '/productivity' }
  if (tab === 'productivity') return { pathname: productivityPath(t.app) }
  // The action log was its own tab; it is Settings › Activity now.
  if (tab === 'logs') return resolveNav({ tab: 'settings', sub: 'logs', hash: t.hash })
  if (tab === 'analytics') {
    // Now and next is a page of its own here; what is past is Analytics'.
    if (t.sub === 'cliproxy' && t.hash === 'live') return { pathname: '/cliproxy' }
    return { pathname: '/analytics', params: { section: t.sub || 'overview', ...t.dates } }
  }
  if (tab === 'settings') {
    // Retired panes land where their settings went (Jobs on the Totems page).
    const land = settingsLanding(t.sub, t.hash)
    if ('tab' in land) return resolveNav(land.tab)
    if ('pane' in land) return { pathname: '/settings', params: land.row ? { sub: land.pane, row: land.row } : { sub: land.pane } }
    return { pathname: '/settings', params: {} }
  }
  const path = Object.prototype.hasOwnProperty.call(TAB_ROUTES, tab) ? TAB_ROUTES[tab as TabId] : '/'
  return { pathname: path }
}


/**
 * A link iOS hands the app (totem://productivity/goals), as the page to open
 * (app/+native-intent.ts). One to a page that has gone, or to one of its old
 * sheets (/goal/<…>, /journal/<id>), opens Productivity. Analytics' pages are one route
 * here, so the page moves into its params and the dates stay; any other is unchanged.
 */
export function currentPath(path: string): string {
  const [, address, query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(String(path).replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')) ?? []
  const [first, second] = (address ?? '').split('/').filter(Boolean)
  if (first === 'analytics' && second) {
    return second === 'cliproxy' && hash === 'live' ? '/cliproxy' : `/analytics?section=${second}${query && `&${query}`}`
  }
  const gone = first === 'goal' || isRetiredApp(first) || (first === 'productivity' && isRetiredApp(second))
  return gone ? '/productivity' : path
}
