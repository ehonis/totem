// Thread actions for the chat list and menus. They live in the chat store now
// (lib/chat/store.ts, ported from the web with settle.ts); this module keeps the
// import site stable and adds the pieces that are UI: settling the open chat moves
// the chat screen on, and a clock that ticks when a snooze runs out.
import { useEffect, useState } from 'react'
import { nextWake } from '../../lib/chat/settle'
import { nextAfterSettle, type SidebarScope } from '../../lib/chat/sidebar'
import { getState, openProject, setActive, settleThread as settle } from '../../lib/chat/store'
import type { ChatThread } from '../../lib/chat/types'
import { isDrawerOpen, showUndo } from '../work/undoDockState'

export {
  unsettleThread, snoozeThread, wakeThread, markRead, markUnread, setPinned,
} from '../../lib/chat/store'

/** What the drawer draws (ChatsNav.tsx): its chats in play top to bottom (sidebar.ts drawnOrder), its scope, and whether the chat screen is showing. */
export interface DrawnList { order: string[]; scope: SidebarScope; showing: boolean }
let drawn: DrawnList | null = null
/** The drawer's list says what it draws each time that changes; it stays mounted. */
export function publishDrawn(next: DrawnList | null) { drawn = next }

/**
 * He settled a chat (a row's Settle or swipe, its menu, the chat's title menu, the running
 * chats). The web's chat/settleOpen.ts: settling the chat on the chat screen opens the next
 * chat in the drawer's order (the row below, else above, else the scope's new chat), and the
 * app's Undo line (features/work/undoDockState.ts: made for the drawer's foot while the drawer is
 * open, else for the chat screen it lands on, and drawn wherever he can see it) offers Undo, which un-settles it and, while the chat
 * screen still shows where the settle put him, opens it again. Any other chat, or
 * chats that settle on their own, move nothing.
 */
export function settleThread(id: string): boolean {
  const d = drawn
  if (!d?.showing || getState().activeId !== id) return settle(id)
  const next = nextAfterSettle(d.order, id)
  const place = d.scope !== 'all' && d.scope !== 'home' ? d.scope : null
  const stillThere = () => {
    const s = getState()
    if (!drawn?.showing) return false
    return next ? s.activeId === next : !s.activeId && (s.projectId ?? null) === place
  }
  const done = settle(id, {
    onUndo: () => { if (stillThere()) setActive(id) },
    showUndo: (text, undo) => showUndo({ id: Date.now(), text, action: { label: 'Undo', run: undo }, where: isDrawerOpen() ? 'drawer' : 'chat' }),
  })
  if (!done) return false
  if (next) setActive(next)
  else openProject(place)
  return true
}

/** The current time, ticking each minute and exactly when the next snooze runs out. */
export function useNow(threads: ChatThread[]) {
  const [at, setAt] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => setAt(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  const wake = nextWake(threads, at)
  useEffect(() => {
    if (!wake) return
    // setTimeout overflows past 2^31-1 ms (about 24 days); the minute tick covers the rest.
    const id = setTimeout(() => setAt(Date.now()), Math.min(2_147_483_647, Math.max(0, wake - Date.now()) + 50))
    return () => clearTimeout(id)
  }, [wake])
  return at
}
