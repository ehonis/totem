// Where a notification's link goes in the app, decided without touching the
// router so it can be checked on its own. A link is a dashboard path in any of
// the shapes web/src/router.ts parseLocation reads ("/inbox#P12",
// "/chat?thread=…", "/productivity/todos", "/settings/providers#usage", old
// "/?tab=…" links), the same path as an absolute URL on the bridge's own origin,
// or a page somewhere else (a GitHub run, a news story).
import { originOf } from '../../lib/links.ts'
import { dateParams, isRetiredApp, type DateParams } from '../../shell/routes.ts'

/** web/src/router.ts TAB_IDS. */
const WEB_TABS = ['overview', 'search', 'chat', 'messages', 'screen', 'productivity', 'totems', 'code', 'dev', 'fleet', 'home', 'feed', 'money', 'analytics', 'cliproxy', 'inbox', 'logs', 'brain', 'settings']
/** web/src/router.ts PRODUCTIVITY_APPS. */
const PRODUCTIVITY = ['todos', 'calendar', 'habits', 'lists']
/** Tabs the app doesn't have: they open on the web dashboard. */
const WEB_ONLY = ['messages', 'screen', 'dev']

export type Destination =
  | { kind: 'external'; url: string }
  | { kind: 'web'; path: string }
  | { kind: 'landing' }
  | { kind: 'tab'; tab: 'overview' | 'search' | 'totems' | 'fleet' | 'home' | 'feed' | 'money' | 'cliproxy' }
  /** A page of Analytics and the dates it is open on; `hash` tells CLIProxy's live page from its past. */
  | { kind: 'analytics'; sub: string | null; hash: string | null; dates: DateParams }
  | { kind: 'chat'; thread: string | null; project: string | null }
  | { kind: 'totem'; id: string }
  | { kind: 'device'; id: string }
  | { kind: 'inbox'; focus: string | null }
  /** The Brain page, with the note a link names (/brain#personal/watches.md) open over it. */
  | { kind: 'brain'; note: string | null }
  | { kind: 'productivity'; app: string | null }
  /** A Settings section as the link names it; routes.ts resolves retired ones (paneRoutes.ts). */
  | { kind: 'settings'; pane: string | null; row: string | null }
  /** Home's alarms; `focus` is the alarm a `home.alarm` push names (/home/alarms#<id>), shown ringing. */
  | { kind: 'alarms'; focus: string | null }

const decode = (s: string) => {
  try { return decodeURIComponent(s.replace(/\+/g, ' ')) } catch { return s }
}

// The app's one origin rule (lib/links.ts): an authority iOS and WHATWG could read
// differently is never the bridge.
export { originOf }

/**
 * Where `url` lands. `bridgeOrigins` are the addresses the bridge answers on
 * (the connection's base URL, PUBLIC_URL): an absolute link on one of them is a
 * dashboard path, any other absolute link opens outside the app.
 */
export function notificationDestination(url: string, bridgeOrigins: (string | null | undefined)[] = []): Destination {
  let rest = String(url || '').trim()
  if (/^[/\\]{2}/.test(rest)) rest = `https://${rest.replace(/^[/\\]+/, '')}`
  if (/^[a-z][a-z0-9+.-]*:/i.test(rest)) {
    const origin = originOf(rest)
    const own = origin && bridgeOrigins.some((b) => b && originOf(b) === origin)
    if (!own) return { kind: 'external', url: rest }
    rest = rest.replace(/^https?:\/\/[^/?#]*/i, '')
  }
  rest = `/${rest.replace(/^[/\\]+/, '')}`

  const hashAt = rest.indexOf('#')
  const hash = hashAt >= 0 ? decode(rest.slice(hashAt + 1)) || null : null
  const beforeHash = hashAt >= 0 ? rest.slice(0, hashAt) : rest
  const queryAt = beforeHash.indexOf('?')
  const pathname = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash
  const params = new Map<string, string>()
  for (const pair of (queryAt >= 0 ? beforeHash.slice(queryAt + 1) : '').split('&')) {
    if (!pair) continue
    const eq = pair.indexOf('=')
    const key = decode(eq >= 0 ? pair.slice(0, eq) : pair)
    if (!params.has(key)) params.set(key, decode(eq >= 0 ? pair.slice(eq + 1) : ''))
  }
  const param = (k: string) => params.get(k) || null

  // parseLocation: a known first segment is the route; an unknown one is not a
  // dashboard page (a file the bridge serves, or a stale link), so the bridge
  // answers it in the browser; a bare "/" falls back to the legacy query.
  const [first, second] = pathname.split('/').filter(Boolean).map(decode)
  let tab: string
  let app: string | null
  let sub: string | null
  if (first) {
    if (!WEB_TABS.includes(first) && !PRODUCTIVITY.includes(first) && !isRetiredApp(first)) return { kind: 'web', path: rest }
    tab = first
    // The app's own old pager link put the tool in the query (/productivity?app=todos).
    app = second || (first === 'productivity' ? param('app') : null)
    sub = second || null
  } else {
    const legacy = param('tab') || (param('thread') || param('project') ? 'chat' : null)
    if (!legacy) return { kind: 'landing' }
    tab = legacy
    app = param('app')
    sub = param('stab')
  }

  // toRoute: Studio and Code are gone; productivity apps live inside Productivity.
  if (tab === 'studio') {
    if (sub === 'skills' || sub === 'connections') tab = 'settings'
    else return { kind: 'tab', tab: 'totems' }
  }
  if (tab === 'code') tab = 'dev'
  // The action log was its own tab; it is Settings › Activity now.
  if (tab === 'logs') { tab = 'settings'; sub = 'logs' }
  // A page that has gone: a notification still on the phone opens the hub.
  if (isRetiredApp(tab)) { app = null; tab = 'productivity' }
  if (PRODUCTIVITY.includes(tab)) { app = tab; tab = 'productivity' }

  if (WEB_ONLY.includes(tab)) return { kind: 'web', path: rest }
  switch (tab) {
    case 'analytics': return { kind: 'analytics', sub, hash, dates: dateParams(param) }
    case 'chat': return { kind: 'chat', thread: param('thread'), project: param('project') }
    case 'totems': {
      const id = param('totem')
      return id ? { kind: 'totem', id } : { kind: 'tab', tab: 'totems' }
    }
    case 'inbox': return { kind: 'inbox', focus: hash }
    case 'brain': return { kind: 'brain', note: hash && /\.md$/i.test(hash) ? hash : null }
    case 'productivity': return { kind: 'productivity', app: app && PRODUCTIVITY.includes(app) ? app : null }
    case 'settings': return { kind: 'settings', pane: sub, row: hash }
    // A machine's notification names it in the hash (fleet/store.mjs).
    case 'fleet': return hash ? { kind: 'device', id: hash } : { kind: 'tab', tab }
    // Home's alarms page, with the alarm the push names; its other sub-pages land on Home.
    case 'home':
      if (sub === 'alarms') return { kind: 'alarms', focus: hash && /^[a-z0-9_]{1,40}$/.test(hash) ? hash : null }
      return { kind: 'tab', tab }
    case 'overview': case 'search': case 'feed': case 'money': case 'cliproxy': return { kind: 'tab', tab }
    default: return { kind: 'landing' }
  }
}
