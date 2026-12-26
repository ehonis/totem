// What the toast deck has to sit above at the bottom of the screen. The open
// chat registers its dock (composer and the tab bar's gap under it), a page (Screen) the tab
// bar's reach, and Tasks its "+" over the bar, each only while its screen is focused.
// ToastHost adds the keyboard on top.
import { useSyncExternalStore } from 'react'

export type ToastFloor = {
  /** Height of the chat's dock from the bottom edge, keyboard down; 0 when no chat is open. */
  dock: number
  /** How much of the keyboard the dock's own bottom gap already absorbs. */
  lift: number
  /** Height of the bottom tab bar from the bottom edge, on a page that shows one outside a chat. */
  bar: number
  /** Controls a page floats just above the bar (Tasks' "+" and Undo line), which the deck clears too. */
  raise: number
}

let floor: ToastFloor = { dock: 0, lift: 0, bar: 0, raise: 0 }
const subs = new Set<() => void>()

export function setToastFloor(patch: Partial<ToastFloor>) {
  const next = { ...floor, ...patch }
  if (next.dock === floor.dock && next.lift === floor.lift && next.bar === floor.bar && next.raise === floor.raise) return
  floor = next
  subs.forEach((fn) => fn())
}

const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn) } }
export const useToastFloor = () => useSyncExternalStore(subscribe, () => floor, () => floor)
