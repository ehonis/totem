// Where the message menu goes, as a pure function of what is on screen, so its
// rules are tested rather than eyeballed (Actions.tsx measures and calls it).
//
// 1. Beside the message, past its tapback badges, level with its top.
// 2. If the composer would push it up over the messages before (the newest
//    message, the one tapbacks reach, is always at the bottom): at the same height
//    but sideways past every same-side bubble and badge in that band, inside the
//    thread's column.
// 3. Else beside it, pushed up; else above it, lined up with its far edge and
//    clear of its badges; else below it.

export interface Box { left: number; right: number; top: number; bottom: number }

export interface MenuPlacementInput {
  /** The menu's own size. */
  w: number
  h: number
  viewportWidth: number
  /** The lowest the menu's bottom may sit: the composer's top less a margin. */
  floor: number
  /** The message's side edge (left for mine, right for theirs), its top and bottom, its far edge. */
  target: { x: number; y: number; bottom?: number; inner?: number; mine?: boolean }
  /** The thread's scrolling column. */
  column: { left: number; right: number }
  /** Bubbles and badge stacks on the target's own side. */
  sameSide: Box[]
}

const EDGE = 8
const PAST_BADGES = 30
const GAP = 16

export function placeMenu({ w, h, viewportWidth, floor, target, column, sameSide }: MenuPlacementInput): { left: number; top: number } {
  const fit = (left: number, top: number) => ({
    left: Math.max(EDGE, Math.min(left, viewportWidth - w - EDGE)),
    top: Math.max(EDGE, Math.min(top, floor - h)),
  })
  // Opened at a point (no message box): there, kept on screen.
  if (target.bottom === undefined) return fit(target.x, target.y)
  const beside = target.mine ? target.x - w - PAST_BADGES : target.x + PAST_BADGES
  const besideFits = beside >= EDGE && beside + w <= viewportWidth - EDGE
  if (besideFits && target.y + h <= floor) return fit(beside, target.y)

  const top = Math.max(EDGE, floor - h)
  const inBand = sameSide.filter((r) => r.bottom > top && r.top < top + h)
  if (inBand.length) {
    const clear = target.mine
      ? Math.min(beside, Math.min(...inBand.map((r) => r.left)) - GAP - w)
      : Math.max(beside, Math.max(...inBand.map((r) => r.right)) + GAP)
    if (clear >= column.left + EDGE && clear + w <= column.right - EDGE) return { left: clear, top }
  }
  if (besideFits) return fit(beside, target.y)
  const outer = target.inner ?? target.x
  const over = target.mine ? outer - w : outer
  const aboveTop = target.y - h - PAST_BADGES
  if (aboveTop >= EDGE) return fit(over, aboveTop)
  return fit(over, target.bottom + EDGE)
}
