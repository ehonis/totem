// The drawer's own pan gesture, kept so a swipeable row inside the drawer can
// block it: a chat row swiped left shows its actions instead of closing the
// drawer. The drawer hands its pan over through `configureGestureHandler`.
import type { PanGesture } from 'react-native-gesture-handler'

/** The drawer opens on a swipe that starts this close to the left edge: a page's own sideways drag begins further in. */
export const DRAWER_EDGE = 40

let pan: PanGesture | undefined

export function keepDrawerPan(gesture: PanGesture) {
  pan = gesture
  return gesture
}

export const drawerPan = () => pan

// The drawer's close, kept for screens over it: a chat opened from the shelf
// sheet closes the sheet and the drawer under it in one go.
let close: (() => void) | undefined

export function keepDrawerClose(fn: () => void) {
  close = fn
}

export const closeDrawer = () => close?.()
