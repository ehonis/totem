// The Overview's app row: every page, tool or pane with no button of its own on the tab
// bar or in the drawer (PLACED in shell/more.ts), so the row repeats neither. Pure, so
// apps.test.ts can check it; the screen adds each one's glyph.
import { withHomeApp } from '../home/logic.ts'
import type { Configured } from '../../shell/more.ts'
import type { NavTarget } from '../../shell/routes.ts'

const APPS = [
  // First: its dot says a totem's report is waiting.
  { id: 'totems', label: 'Totems', to: 'totems' },
  { id: 'analytics', label: 'Analytics', to: 'analytics' },
  // Each Productivity tool opens its own page (#177), named as its top bar names it.
  { id: 'todos', label: 'Tasks', to: 'todos' },
  { id: 'calendar', label: 'Calendar', to: 'calendar' },
  { id: 'habits', label: 'Habits', to: 'habits' },
  { id: 'lists', label: 'Lists', to: 'lists' },
  { id: 'inbox', label: 'Inbox', to: 'inbox' },
  { id: 'fleet', label: 'Fleet', to: 'fleet' },
  { id: 'money', label: 'Money', to: 'money' },
  { id: 'cliproxy', label: 'CLIProxy', to: 'cliproxy' },
  { id: 'brain', label: 'Brain', to: 'brain' },
  { id: 'logs', label: 'Activity', to: { tab: 'settings', sub: 'logs' } },
  { id: 'skills', label: 'Skills', to: { tab: 'settings', sub: 'skills' } },
] as const

export type OverviewAppId = (typeof APPS)[number]['id'] | 'home'
export interface OverviewApp { id: OverviewAppId; label: string; to: NavTarget }

/** Home (after Fleet), Money and CLIProxy show only once they are set up. */
export const overviewApps = (configured: Configured = {}): OverviewApp[] =>
  withHomeApp<OverviewApp>(
    APPS.filter(({ id }) => (id === 'money' || id === 'cliproxy' ? Boolean(configured[id]) : true)),
    Boolean(configured.home),
    { id: 'home', label: 'Home', to: 'home' },
  )
