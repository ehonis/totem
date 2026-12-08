// The app's one Undo line, as data (undoDock.tsx draws it). A newer line replaces the
// older, wherever each is docked. A line names where it was made for (`where`): the
// drawer's foot (the default: a discarded draft, a task), or the chat screen (a chat
// settled while the drawer was closed, features/chat/threadOps.ts). It is drawn where he
// can see it: a 'chat' line moves into the drawer's foot while the drawer is open over
// the chat screen, and back when it closes (`dockOf`), since a closed drawer stays
// mounted off screen and a line there would run out unseen. Each move remounts the line,
// which starts its timer again: he gets the full time wherever it turns up.
import type { UndoState } from '../todos/detail/bits'

export type UndoDock = 'drawer' | 'chat'
export type DockedLine = UndoState & { where?: UndoDock }

let line: DockedLine | null = null
let drawerOpen = false
const subs = new Set<() => void>()
const emit = () => subs.forEach((fn) => fn())

export const subscribeUndo = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn) } }
export const currentUndo = () => line
export const isDrawerOpen = () => drawerOpen

export function showUndo(next: DockedLine | null) {
  const was = line
  line = next
  emit()
  // A pressed line is closed before its action runs; onGone waits for that.
  if (was?.onGone && was !== next) setTimeout(was.onGone, 0)
}

/** The drawer says whether it is open (ChatsNav, from useDrawerStatus). */
export function setDrawerOpen(open: boolean) {
  if (open === drawerOpen) return
  drawerOpen = open
  emit()
}

/** Where a line is drawn: a drawer line in the drawer; a chat line on the chat screen, or in the drawer while it is open. */
export function dockOf(l: DockedLine, open: boolean): UndoDock {
  return (l.where ?? 'drawer') === 'chat' && !open ? 'chat' : 'drawer'
}
