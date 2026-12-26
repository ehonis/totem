import { describe, expect, it } from 'vitest'
import { createFollow } from './follow'

describe('following the chat bottom', () => {
  it('follows at the bottom and stops when he scrolls up', () => {
    const f = createFollow()
    expect(f.following).toBe(true)
    expect(f.scrolled(400)).toBe(false)
    expect(f.following).toBe(false)
    expect(f.scrolled(10)).toBe(true)
    expect(f.following).toBe(true)
  })

  // #270: chats opened short of their end.
  it('a late event of our own jump, after the log grew, does not read as scrolling up', () => {
    const f = createFollow()
    f.open()
    expect(f.scrolled(1400, 9000)).toBe(true)
    expect(f.following).toBe(true)
    // The log settles and is followed; then he scrolls up.
    expect(f.scrolled(0, 10_400)).toBe(true)
    expect(f.scrolled(300, 10_100)).toBe(false)
    // Growing below him, or scrolling part of the way back, does not take hold again.
    expect(f.scrolled(700, 10_100)).toBe(false)
    expect(f.scrolled(500, 10_300)).toBe(false)
    expect(f.scrolled(20, 10_780)).toBe(true)
  })

  it('scrolling up a little at a time still stops the following', () => {
    const f = createFollow()
    f.scrolled(0, 1000)
    expect(f.scrolled(50, 950)).toBe(true)
    expect(f.scrolled(90, 910)).toBe(false)
  })

  // #266 review: opening the chat jumps to the bottom, and that jump's scroll event
  // arrived after the landing had started. Read as "at the bottom", it pinned the
  // chat again, so the log growing (an image loading) snapped it back down.
  it('a landing ignores the opening jump\'s scroll event, so the log growing does not pull it down', () => {
    const f = createFollow()
    f.open()
    f.startLanding()
    expect(f.scrolled(0)).toBeNull()
    expect(f.following).toBe(false)
    // An image above loads; the ResizeObserver and the layout effect ask.
    expect(f.following).toBe(false)
    expect(f.endLanding(true, 4000)).toBe(false)
    expect(f.following).toBe(false)
    // After landing, his own scrolling decides again.
    expect(f.scrolled(5)).toBe(true)
  })

  it('a landing that never found its message goes back to following', () => {
    const f = createFollow()
    f.startLanding()
    f.endLanding(false)
    expect(f.following).toBe(true)
  })

  // Round 2: a landing cut short by hiding the chat never ended, and following
  // stayed off until a reload.
  it('opening the chat again ends a landing that was cut short', () => {
    const f = createFollow()
    f.startLanding()
    f.open()
    expect(f.following).toBe(true)
    expect(f.scrolled(0)).toBe(true)
  })

  it('a message too near the bottom to scroll to leaves the chat following', () => {
    const f = createFollow()
    f.startLanding()
    expect(f.endLanding(true, 20)).toBe(true)
    expect(f.following).toBe(true)
  })
})

describe('gliding to the bottom', () => {
  it('a smooth scroll down keeps following through its in-between scroll events', () => {
    const f = createFollow()
    f.scrolled(900)
    expect(f.following).toBe(false)
    f.glide()
    expect(f.scrolled(600)).toBe(true)
    expect(f.following).toBe(true)
    expect(f.scrolled(20)).toBe(true)
    // Arrived: his scrolling decides again.
    expect(f.scrolled(300)).toBe(false)
  })

  it('his own input during a glide hands the decision back to him', () => {
    const f = createFollow()
    f.glide()
    f.interrupt()
    expect(f.scrolled(500)).toBe(false)
    expect(f.following).toBe(false)
  })
})

describe('find open', () => {
  it('nothing near the end follows it until find closes', () => {
    const f = createFollow()
    f.hold(true)
    // The last followed line's own scroll event, and going to a match in the last screenful.
    f.scrolled(0, 900)
    expect(f.following).toBe(false)
    f.hold(false)
    f.scrolled(0, 900)
    expect(f.following).toBe(true)
  })

  // Closing find jumped to the end, off the match, once the reply had grown below it.
  it('closed away from the end, it does not follow; back at the end, it does', () => {
    const f = createFollow()
    f.scrolled(0, 900)
    f.hold(true)
    // Grown below him: no scroll of his, but the end is gone.
    expect(f.scrolled(1069, 900)).toBe(false)
    f.hold(false)
    expect(f.scrolled(1069, 900)).toBe(false)
    expect(f.following).toBe(false)
    expect(f.scrolled(10, 1959)).toBe(true)
  })

  it('closed before any reading of the growth, it still does not follow', () => {
    const f = createFollow()
    f.scrolled(0, 900)
    f.hold(true)
    f.hold(false)
    expect(f.scrolled(1069, 900)).toBe(false)
  })

  it('sending or the jump arrow goes to the end all the same', () => {
    const f = createFollow()
    f.hold(true)
    f.glide()
    expect(f.following).toBe(true)
  })
})
