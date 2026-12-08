import { describe, expect, it } from 'vitest'
import { placeMenu, type MenuPlacementInput } from './menuPlacement'

// A 1400×900 window; the thread's column from x 400 to 1400; composer top at 840.
const base: Omit<MenuPlacementInput, 'target' | 'sameSide'> = { w: 300, h: 200, viewportWidth: 1400, floor: 832, column: { left: 400, right: 1400 } }
const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })

describe('placeMenu', () => {
  it('sits beside a message, past its badges, level with its top', () => {
    expect(placeMenu({ ...base, target: { x: 700, y: 300, bottom: 340, inner: 560 }, sameSide: [] })).toEqual({ left: 730, top: 300 })
    expect(placeMenu({ ...base, target: { x: 1100, y: 300, bottom: 340, inner: 1300, mine: true }, sameSide: [] })).toEqual({ left: 770, top: 300 })
  })

  it('near the composer, moves sideways past the same-side bubbles it would cover', () => {
    // Theirs at the bottom (the newest); a wide bubble of theirs and its badges just above.
    const target = { x: 640, y: 760, bottom: 800, inner: 560 }
    const above = [box(560, 680, 1000, 730), box(960, 660, 1040, 690), box(560, 760, 640, 800)]
    const out = placeMenu({ ...base, target, sameSide: above })
    expect(out.top).toBe(632)
    expect(out.left).toBe(1056) // past the badges' right edge (1040) plus the gap
    expect(out.top + base.h).toBeLessThanOrEqual(base.floor)
  })

  it('ignores bubbles outside its band', () => {
    const target = { x: 640, y: 760, bottom: 800, inner: 560 }
    const out = placeMenu({ ...base, target, sameSide: [box(560, 100, 1300, 200)] })
    expect(out.left).toBe(670)
  })

  it('with no room sideways, sits above the target lined up with its far edge, clear of its badges', () => {
    const target = { x: 640, y: 760, bottom: 800, inner: 560 }
    const out = placeMenu({ ...base, target, sameSide: [box(560, 680, 1390, 730)] })
    // Beside still fits the window, so it stays beside, pushed up to the floor.
    expect(out).toEqual({ left: 670, top: 632 })
    const narrow = placeMenu({ ...base, viewportWidth: 900, column: { left: 400, right: 900 }, target: { x: 640, y: 760, bottom: 800, inner: 560 }, sameSide: [box(560, 680, 890, 730)] })
    expect(narrow).toEqual({ left: 560, top: 530 })
  })

  it('opened at a point, stays on screen and above the composer', () => {
    expect(placeMenu({ ...base, target: { x: 1350, y: 880 }, sameSide: [] })).toEqual({ left: 1092, top: 632 })
  })
})
