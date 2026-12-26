/**
 * Which page an address is, and when opening one counts, for the page opens the bridge
 * keeps (analytics/history/, docs/analytics.md). A page id is all that is ever sent.
 *
 * The iPhone app copies this file byte for byte (mobile/src/lib/analytics/pages.ts), and
 * the bridge accepts only the ids listed here: a new page is added to PAGES.
 */

const TOOLS = ['todos', 'calendar', 'habits', 'lists']

/** The first part of an address to its page, on the web and in the app. */
const PAGES: Record<string, string> = {
  '': 'overview',
  overview: 'overview',
  search: 'search',
  chat: 'chat',
  messages: 'messages',
  screen: 'screen',
  totems: 'totems',
  totem: 'totems',
  dev: 'dev',
  fleet: 'fleet',
  home: 'home',
  feed: 'feed',
  money: 'money',
  analytics: 'analytics',
  cliproxy: 'analytics',
  inbox: 'inbox',
  brain: 'brain',
  settings: 'settings',
  list: 'lists',
}

export const PAGE_IDS: readonly string[] = [...new Set([...Object.values(PAGES), 'productivity', ...TOOLS])]
export const PAGE_CLIENTS: readonly string[] = ['web', 'desktop', 'app']

/** The page an address opens; null for something drawn over a page, like a sheet. */
export function pageId(path: string): string | null {
  const [first = '', second = ''] = path.split(/[?#]/)[0].split('/').filter(Boolean)
  if (first === 'productivity') return TOOLS.includes(second) ? second : 'productivity'
  // The app's sheets over these two: /chat/model, /overview/away.
  if (second && (first === 'chat' || first === 'overview')) return null
  return Object.prototype.hasOwnProperty.call(PAGES, first) ? PAGES[first] : null
}

/**
 * Calls `opened` once each time the page changes. Settings sits over the page it was
 * opened from, so closing it is not a second open. `already` is a page he had open
 * before this load (a reload, an update), which is not a new open either.
 */
export function pageTracker(opened: (page: string) => void, already: string | null = null) {
  let current = already
  let under: string | null = null
  return (page: string | null) => {
    if (!page || page === current) return
    const closedSettings = current === 'settings' && page === under
    under = current
    current = page
    if (!closedSettings) opened(page)
  }
}
