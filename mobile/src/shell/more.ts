// The drawer's More menu: every page the tab bar has no room for, as the web rail's
// More holds the pages that don't fit it. Pure, so more.test.ts can check that no
// page is left without a way in.
import { TAB_ROUTES, type TabId } from './routes.ts'

export interface MorePage {
  id: TabId
  label: string
  /** The system menu's symbol: the SF Symbol nearest the page's glyph in navIcons.tsx. */
  symbol: string
}

const PAGES: MorePage[] = [
  { id: 'inbox', label: 'Inbox', symbol: 'tray' },
  { id: 'totems', label: 'Totems', symbol: 'square.stack.3d.up' },
  { id: 'fleet', label: 'Fleet', symbol: 'server.rack' },
  { id: 'home', label: 'Home', symbol: 'house' },
  { id: 'analytics', label: 'Analytics', symbol: 'chart.bar' },
  { id: 'cliproxy', label: 'CLIProxy', symbol: 'key' },
  { id: 'money', label: 'Money', symbol: 'wallet.pass' },
  { id: 'brain', label: 'Brain', symbol: 'brain' },
]

/** Pages with a place of their own: the tab bar's four, and the drawer's Search and Settings. */
export const PLACED: readonly TabId[] = ['chat', 'productivity', 'feed', 'overview', 'search', 'settings']

/** Home, Money and CLIProxy are listed only once they are set up, as on the web's rail. */
export type Configured = Partial<Record<'home' | 'money' | 'cliproxy', boolean>>

export const morePages = (configured: Configured = {}): MorePage[] =>
  PAGES.filter(({ id }) => (id === 'home' || id === 'money' || id === 'cliproxy' ? Boolean(configured[id]) : true))

/** The More page a path is on, or one of its sub-pages (/fleet/<id>); null anywhere else. */
export const moreOn = (path: string): MorePage | null =>
  PAGES.find(({ id }) => path === TAB_ROUTES[id] || path.startsWith(`${TAB_ROUTES[id]}/`)) ?? null
