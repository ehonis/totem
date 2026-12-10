// Settling by hand, T3 Code's way: settle the chat open in the main view and the view
// moves on to the next chat he can see in the chats panel, as the panel draws it right now
// (its scope, Recent or By task, the Working shelf only while it is open; sidebar.ts
// drawnOrder and nextAfterSettle): the row below, else the one above, else the scope's new
// chat (Home, or the scoped project's page). Undo always un-settles it, and brings him back
// to it while the view is still where the settle put it. Settling any other chat moves nothing.
//
// Every Settle he presses goes through settleByOwner: a row's Settle chip, its hover
// action and "…" menu, the running-chats panel, the leader's `c s` (`g c s` by default).
// The chats that settle on their own (mark_chat_done once read and left, a finished task,
// days without activity) are worked out on read in settle.ts and never come through here,
// so they never move him.
import { getState, openProject, setActive, settleThread } from './store'
import { getOnScreen } from './onScreen'
import { attentionOf } from './attention'
import { keptOpenId } from './settle'
import { drawnOrder, inPlay, nextAfterSettle, sidebarLists, type SidebarScope } from './sidebar'
import { getSidebarScope } from './chatsScope'
import { shelfOpen } from './shelves'
import { getChatsOrder } from '../tasksnav/order'
import { playByTask, t3InPlay } from '../tasksnav/lists'
import { getWork } from '../work/state'

/** The chats he can see in the panel's list right now, top to bottom, with the open chat in its place. */
export function panelOrder(scope: SidebarScope = getSidebarScope(), now = Date.now()): string[] {
  const s = getState()
  const lists = sidebarLists(s.threads, {
    now, autoDays: s.prefs.autoSettleDays ?? 3, live: (id) => !!s.runs[id], needsYou: (t) => !!attentionOf(t, s.handoffs[t.id]),
    openId: keptOpenId(s.activeId, s.openedSettled), activeId: s.activeId, scope, projects: s.projects,
  })
  // By task places each task's group where its latest chat or T3 Code thread is, as the panel does.
  const tasks = getWork().tasks
  const play = getChatsOrder() === 'task' ? playByTask(inPlay(lists, now), tasks, t3InPlay(tasks, scope, s.projects, now), now) : null
  return drawnOrder(lists, play, { working: shelfOpen(scope, 'working') })
}

/** The chat is the one open in the main view, on screen (ChatView's useViewing). */
const onMainView = (id: string) => getState().activeId === id && getOnScreen().open.has(id)

/** He pressed Settle on `id`. Returns whether it settled. */
export function settleByOwner(id: string): boolean {
  if (!onMainView(id)) return settleThread(id)
  // Read the order before the settle takes the chat out of it.
  const scope = getSidebarScope()
  const next = nextAfterSettle(panelOrder(scope), id)
  const place = scope !== 'all' && scope !== 'home' ? scope : null
  // Still where the settle put him: that chat on screen, or the scope's new chat.
  const stillThere = () => {
    const s = getState()
    const screen = getOnScreen()
    return next ? s.activeId === next && screen.open.has(next) : screen.main && !s.activeId && (s.projectId ?? null) === place
  }
  if (!settleThread(id, { onUndo: () => { if (stillThere()) setActive(id) } })) return false
  if (next) setActive(next)
  else openProject(place)
  return true
}
