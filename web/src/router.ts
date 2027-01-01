/**
 * Path-based routing for the dashboard.
 *
 * Every tab is a real URL — `/productivity/calendar`, `/settings/providers` —
 * rather than the `/?tab=…&app=…&stab=…` query soup this used to be. The bridge
 * already serves index.html for any unknown path (bridge.ts ▸ serveStatic), so
 * a deep link and a refresh both land where you'd expect.
 *
 * Query params are kept only for things that aren't hierarchy: `?thread=<id>`
 * on /chat, the dates on /analytics. Old `?tab=` links (iOS Shortcut replies, saved bookmarks, anything
 * the assistant wrote before this change) still resolve — `parseLocation` reads
 * them, and App rewrites the URL to the new shape on boot.
 */

import { MOVED_SECTIONS, SETTINGS_SECTIONS } from './components/settings/sections.ts'
import { readView, viewQuery } from './analytics/range.ts'

export interface Route {
  tab: string
  /** Sub-app inside Productivity (todos | calendar | habits | lists). */
  app: string | null
  /** Sub-tab inside Settings / Studio. */
  sub: string | null
  /** Section to scroll to once the view is up (no leading '#'). */
  hash: string | null
}

/** A navigation target: a bare tab id, or any part of a route. */
export type NavTarget = string | Partial<Route>

export const TAB_IDS = [
  'overview', 'search', 'chat', 'messages', 'screen', 'productivity', 'totems', 'code', 'dev', 'fleet', 'home', 'feed', 'money', 'analytics', 'cliproxy', 'inbox', 'logs', 'brain', 'settings',
]

// Todos/Calendar/Habits are apps *inside* Productivity, but their ids still turn
// up on their own in old links, the `landingTab` pref, and Overview's View buttons.
export const PRODUCTIVITY_APPS = ['todos', 'calendar', 'habits', 'lists']
// Pages Productivity used to have. Their old links, bookmarks and notifications open it.
const RETIRED_APPS = ['goals', 'recs', 'journal']
export const DEFAULT_PRODUCTIVITY_APP = 'todos'

const SUB_TABS: Record<string, readonly string[]> = {
  settings: SETTINGS_SECTIONS,
  analytics: ['overview', 'work', 'activity', 'dev', 'agents', 'ai', 't3-code', 'tools', 'cliproxy', 'sleep', 'habits', 'spending', 'machines'],
  // Home's screens: /home/automations#<id> (the editor; `new` makes one),
  // /home/alarms (the alarm editor's place) and /home/admin (HA's own settings).
  home: ['automations', 'alarms', 'admin'],
}

export const productivityApp = (id?: string | null) =>
  id && PRODUCTIVITY_APPS.includes(id) ? id : null

const validSub = (tab: string, sub?: string | null) =>
  sub && SUB_TABS[tab]?.includes(sub) ? sub : null

/** Fold a bare id (which may be a productivity app) into a full route. */
export function toRoute(target: NavTarget): Route {
  const partial = typeof target === 'string' ? { tab: target } : { ...target }
  // Studio is gone: its jobs became Totems, its skills and connections live in
  // Settings. Old links still land.
  if (partial.tab === 'studio') {
    if (partial.sub === 'skills' || partial.sub === 'connections') return toRoute({ ...partial, tab: 'settings' })
    return toRoute({ tab: 'totems', hash: partial.hash })
  }
  if (partial.tab && RETIRED_APPS.includes(partial.tab)) return toRoute({ tab: 'productivity', app: partial.app })
  // The logins themselves; Analytics opens on their history.
  if (partial.tab === 'cliproxy') return toRoute({ ...partial, tab: 'analytics', sub: 'cliproxy', hash: partial.hash || 'live' })
  // The Code tab folded into Dev, whose last section is the same repo list.
  if (partial.tab === 'code') return toRoute({ ...partial, tab: 'dev' })
  // The action log is a Settings pane; /logs is its old address.
  if (partial.tab === 'logs') return toRoute({ tab: 'settings', sub: 'logs', hash: partial.hash })
  if (partial.tab === 'settings') {
    const moved = partial.sub ? MOVED_SECTIONS[partial.sub] : undefined
    if (moved?.tab) return toRoute({ tab: moved.tab })
    if (moved) return toRoute({ tab: 'settings', sub: moved.sub, hash: moved.hash ?? partial.hash })
    // Usage was the bottom of Providers; links the bridge sends still say so.
    if (partial.sub === 'providers' && partial.hash === 'usage') return toRoute({ tab: 'settings', sub: 'usage' })
  }
  const app = productivityApp(partial.tab) || productivityApp(partial.app)
  const tab = productivityApp(partial.tab) ? 'productivity' : (partial.tab || 'overview')
  return {
    tab: TAB_IDS.includes(tab) ? tab : 'overview',
    app: tab === 'productivity' ? app : null,
    sub: validSub(tab, partial.sub),
    hash: partial.hash || null,
  }
}

// Tabs that always have a pane showing, so the URL should name it rather than
// leaving `/settings` pointing at whatever the view happens to default to.
const DEFAULT_SUB: Record<string, string> = { settings: 'general', analytics: 'overview' }

/** Fill in the app / sub-tab a bare tab URL implies. */
export function withDefaults(route: Route, landing?: string | null): Route {
  if (route.tab === 'productivity' && !route.app) {
    return { ...route, app: productivityApp(landing) || DEFAULT_PRODUCTIVITY_APP }
  }
  if (!route.sub && DEFAULT_SUB[route.tab]) {
    return { ...route, sub: DEFAULT_SUB[route.tab] }
  }
  return route
}

/**
 * Where a navigation target lands, given where you are now.
 *
 * Fields the target names win. A target that names no tab is a move *within*
 * the current one (a sub-tab switch). Anything left over comes from `memory` —
 * the app/sub-tab you last had open on the destination tab — so returning to
 * Productivity or Settings doesn't reset the pane you were using.
 */
export function resolveTarget(
  current: Route,
  target: NavTarget,
  memory: Partial<Route> = {},
  landing?: string | null,
): Route {
  const partial = typeof target === 'string' ? { tab: target } : target
  const given = Object.fromEntries(Object.entries(partial).filter(([, v]) => v !== undefined))
  const wanted = { ...given, tab: (given as Partial<Route>).tab ?? current.tab }
  const staying = toRoute(wanted).tab === current.tab
  const carried = staying ? { app: current.app, sub: current.sub } : memory
  return withDefaults(toRoute({ ...carried, ...wanted }), landing)
}

/** The URL for a route: /tab[/app|/sub][#hash], preserving ?project= and ?thread= on chat. */
export function buildPath(route: Route, search = ''): string {
  const parts = [route.tab]
  if (route.tab === 'productivity' && route.app) parts.push(route.app)
  if (route.sub) parts.push(route.sub)
  const query = route.tab === 'chat' ? threadQuery(search)
    : route.tab === 'totems' ? totemQuery(search)
    : route.tab === 'search' ? searchQuery(search)
    : route.tab === 'messages' ? messagesQuery(search)
    : route.tab === 'analytics' ? viewQuery(readView(search))
    : ''
  return `/${parts.join('/')}${query}${route.hash ? `#${route.hash}` : ''}`
}

/**
 * The address bar as a route, for a URL put there by anything but navigate(). One
 * inside Productivity is rewritten to the page it opened, so the address of a page
 * that has gone does not stay in the bar.
 */
export function readAddress(landing?: string): Route {
  const next = parseLocation(window.location, landing)
  if (next.tab === 'productivity') window.history.replaceState(window.history.state, '', buildPath(next))
  return next
}

/** On /search, ?q= is the search. */
function searchQuery(search: string): string {
  const q = new URLSearchParams(search).get('q')
  return q ? `?q=${encodeURIComponent(q)}` : ''
}

/** On /messages, ?chat=<id> opens that conversation. */
function messagesQuery(search: string): string {
  const chat = new URLSearchParams(search).get('chat')
  return chat && /^\d+$/.test(chat) ? `?chat=${chat}` : ''
}

/** On /totems, ?totem=<id> opens that totem. */
function totemQuery(search: string): string {
  const totem = new URLSearchParams(search).get('totem')
  return totem ? `?totem=${encodeURIComponent(totem)}` : ''
}

/** Keep only ?project= and ?thread= — the query params that still mean something. */
function threadQuery(search: string): string {
  const params = new URLSearchParams(search)
  const out = new URLSearchParams()
  for (const key of ['project', 'thread']) { const v = params.get(key); if (v) out.set(key, v) }
  const q = out.toString()
  return q ? `?${q}` : ''
}

/**
 * Read the current location as a route.
 *
 * Path wins; a legacy `?tab=`/`?app=`/`?stab=` query is the fallback, so old
 * links keep working. `?thread=` on its own still means "open the chat".
 * `landing` (the user's default-tab pref) fills an empty path.
 */
export function parseLocation(loc: Location, landing?: string): Route {
  const params = new URLSearchParams(loc.search)
  const segments = loc.pathname.split('/').filter(Boolean)
  const hash = loc.hash ? loc.hash.slice(1) : null

  // An unknown first segment is a stale or typo'd URL, not a tab — fall through.
  const [first, second] = segments
  if (first && (TAB_IDS.includes(first) || productivityApp(first) || RETIRED_APPS.includes(first))) {
    return withDefaults(toRoute({ tab: first, app: second, sub: second, hash }), landing)
  }

  // Legacy query form, or a bare "/" — fall back to ?tab=, then the landing pref.
  const legacyTab = params.get('tab')
  const target = legacyTab
    || (params.get('thread') || params.get('project') ? 'chat' : null)
    || landing
    || 'overview'
  return withDefaults(
    toRoute({ tab: target, app: params.get('app'), sub: params.get('stab'), hash }),
    landing,
  )
}
