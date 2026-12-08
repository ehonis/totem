// The chats panel as data, the way T3 Code's sidebar lists threads: one list of
// every chat, whatever project or folder it is filed in, on five shelves.
//
//   Pinned    chats he pinned, in pin order (newest first)
//   (list)    everything else still in play: finished, unread, waiting on him,
//             or just not settled yet; the one he last wrote in first
//   Working   chats with a reply running right now, or waiting for something Totem
//             wakes them for (settle.ts isWaiting), in the same order; one that
//             stops to ask him something moves up into the list
//   Snoozed   out of the way until a time, soonest first
//   Settled   done with, most recent first; one shelf for every project
//
// Nothing is filed away by project any more: a chat in a folder three levels
// down shows next to one at Home, with its place named on the row. A scope
// (one project and its folders, or Home) narrows the list when he asks for it.
// Totems' own chats are not listed; they live with their totems.
//
// A chat's place is when he last wrote in it (settle.ts placedAt), never the agent's
// activity: a reply streaming in, finishing or asking never moves a row up the list,
// so chats running side by side keep their places. Only a change of shelf moves one.
import type { ChatThread, Project } from './types'
import { ghostGone, isSnoozed, isWaiting, placedAt, settledAt } from './settle'

/** What the list shows: every chat, the ones in no project, or one project and its folders. */
export type SidebarScope = 'all' | 'home' | string

export interface SidebarLists {
  pinned: ChatThread[]
  inbox: ChatThread[]
  working: ChatThread[]
  snoozed: ChatThread[]
  settled: ChatThread[]
}

export interface SidebarOptions {
  now: number
  autoDays: number
  /** A reply is running in this chat. */
  live: (id: string) => boolean
  /** It is waiting on him (a question, an approval, the browser, a proposal): it belongs in the list, never under Working or Settled on its own. */
  needsYou?: (t: ChatThread) => boolean
  /** The chat on screen, which keeps its place while it is open (settle.ts). */
  openId?: string | null
  /** The chat that is open, listed even before its first message. */
  activeId?: string | null
  scope?: SidebarScope
  projects?: Project[]
}

/** Does this chat fall inside the scope? A chat in a deleted project counts as Home. */
export function inScope(t: Pick<ChatThread, 'projectId'>, scope: SidebarScope, projects: Project[]): boolean {
  if (scope === 'all') return true
  const p = t.projectId ? projects.find((x) => x.id === t.projectId) : undefined
  if (scope === 'home') return !p
  return !!p && (p.id === scope || p.parentId === scope)
}

/** A chat the list shows at all: it has been written in (or is open or running), and is not a totem's own. */
export function listed(t: ChatThread, activeId: string | null | undefined, live: (id: string) => boolean): boolean {
  if (t.totemId) return false
  return t.messages.length > 0 || (t.messageCount ?? 0) > 0 || t.id === activeId || live(t.id)
}

export function sidebarLists(threads: ChatThread[], o: SidebarOptions): SidebarLists {
  const { now, autoDays, live, needsYou = () => false, openId = null, activeId = null, scope = 'all', projects = [] } = o
  const out: SidebarLists = { pinned: [], inbox: [], working: [], snoozed: [], settled: [] }
  const settledOrder = new Map<string, number>()
  for (const t of threads) {
    if (!listed(t, activeId, live) || !inScope(t, scope, projects)) continue
    if (isSnoozed(t, now)) { out.snoozed.push(t); continue }
    // Waiting on him stays in play, whatever would settle it on its own (age, a finished
    // task, the agent's "done"); only his own Settle shelves it (settle.ts settledAt).
    const at = settledAt(t, now, autoDays, live(t.id), t.id === openId, needsYou(t))
    if (ghostGone(t, at)) continue
    if (at) { settledOrder.set(t.id, at); out.settled.push(t); continue }
    if (t.pinned) out.pinned.push(t)
    else if ((live(t.id) || isWaiting(t)) && !needsYou(t)) out.working.push(t)
    else out.inbox.push(t)
  }
  const recent = (a: ChatThread, b: ChatThread) => placedAt(b, now) - placedAt(a, now) || a.id.localeCompare(b.id)
  out.pinned.sort(recent)
  out.inbox.sort(recent)
  out.working.sort(recent)
  out.snoozed.sort((a, b) => (a.snoozedUntil || 0) - (b.snoozedUntil || 0))
  out.settled.sort((a, b) => (settledOrder.get(b.id) || 0) - (settledOrder.get(a.id) || 0) || a.id.localeCompare(b.id))
  return out
}

/** Everything in play, Working too, in the list's order (placedAt): what By task gathers under each chat's task (tasksnav/lists.ts playByTask). */
export function inPlay(lists: SidebarLists, now: number): ChatThread[] {
  return [...lists.inbox, ...lists.working].sort((a, b) => placedAt(b, now) - placedAt(a, now) || a.id.localeCompare(b.id))
}

/** A row of the By task list (playByTask), as far as the order of its chats goes. */
export type PlayRow = { kind: 'task'; group: { chats: readonly ChatThread[] } } | { kind: 'chat'; chat: ChatThread }

/**
 * The chats in play he can see in the panel, top to bottom: Pinned, then the list, then
 * Working (Recent), whose rows count only while its shelf is open (`working`; the app's
 * drawer never folds it). `play`: the By task list, which draws each task's chats where the
 * task sits and folds Working in. Unsent drafts, Snoozed and Settled are not in it: settling
 * never moves him onto a draft or a shelf.
 */
export function drawnOrder(lists: SidebarLists, play: readonly PlayRow[] | null = null, { working = true }: { working?: boolean } = {}): string[] {
  const out = lists.pinned.map((t) => t.id)
  if (play) for (const r of play) out.push(...(r.kind === 'task' ? r.group.chats.map((c) => c.id) : [r.chat.id]))
  else out.push(...lists.inbox.map((t) => t.id), ...(working ? lists.working.map((t) => t.id) : []))
  return out
}

/**
 * Where the main view goes when he settles the open chat `id`: the row below it in `order`
 * (drawnOrder, read before the settle), else the row above, else null, meaning no chat is
 * left in the scope and the view goes to the scope's new chat (Home, or the project's page).
 * A chat the list doesn't draw (snoozed, or outside the scope) goes to the list's first row.
 */
export function nextAfterSettle(order: readonly string[], id: string): string | null {
  const i = order.indexOf(id)
  if (i < 0) return order[0] ?? null
  return order[i + 1] ?? order[i - 1] ?? null
}

/** Where a chat lives, for its row: "Acme › Network refresh", "Acme", or '' at Home. */
export function placeLabel(t: Pick<ChatThread, 'projectId'>, projects: Project[]): string {
  const p = t.projectId ? projects.find((x) => x.id === t.projectId) : undefined
  if (!p) return ''
  const parent = p.parentId ? projects.find((x) => x.id === p.parentId) : undefined
  return parent ? `${parent.name} › ${p.name}` : p.name
}

/** The scope's name on its button. */
export function scopeLabel(scope: SidebarScope, projects: Project[]): string {
  if (scope === 'all') return 'All chats'
  if (scope === 'home') return 'Home'
  return projects.find((p) => p.id === scope)?.name || 'All chats'
}

/** A scope that still exists (a deleted project falls back to every chat). */
export function validScope(scope: string | null | undefined, projects: Project[]): SidebarScope {
  if (!scope || scope === 'all' || scope === 'home') return (scope as SidebarScope) || 'all'
  return projects.some((p) => p.id === scope) ? scope : 'all'
}
