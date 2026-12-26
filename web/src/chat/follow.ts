/**
 * Whether the chat follows its bottom (ChatView's scrolling). It follows while
 * the owner is at the bottom and stops the moment he scrolls up to read.
 *
 * A search hit landing on an older message (landing.ts) holds following off
 * until it has landed: opening the chat jumps to the bottom first, and that
 * jump's scroll event arrives a frame later. Read as "he is at the bottom", it
 * pinned the chat again, and every image or code block that grew the log then
 * snapped it back down, away from the message (#266 review).
 */
export const AT_BOTTOM_PX = 80

export interface Follow {
  /** Stick to the bottom as the log grows (new tokens, images loading). */
  readonly following: boolean
  /**
   * Opening (or showing again) a chat starts at its bottom, and ends any landing:
   * one cut short when the chat was hidden never called endLanding, and a landing
   * still pending starts again straight after (#266 review, round 2).
   */
  open(): void
  /**
   * A scroll event: the distance from the bottom, and where the view is (scrollTop).
   * Returns whether the jump arrow should hide (following), or null while a landing
   * ignores it. Only a view that moved up stops the following: a jump of ours reports
   * its scroll event a frame late, and by then a code block or a picture may have grown
   * the log, so "far from the bottom" alone once read as him scrolling up, and chats
   * opened short of their end (#270).
   */
  scrolled(fromBottom: number, top?: number): boolean | null
  /** The view is about to be moved for him (the minimap): stop following until he is back at the end. */
  release(): void
  /**
   * Find is open: no following, wherever the view is, until it closes or he goes to the end
   * himself (send, the jump arrow). `release` alone was undone by the next scroll event near
   * the end, and a growing reply then pulled the view off a match in the last screenful.
   * Closed, it follows only if a scroll reading then says he is at the end.
   */
  hold(on: boolean): void
  /** A search hit is landing: stop following, and ignore scroll events until it ends. */
  startLanding(): void
  /**
   * It landed, `fromBottom` pixels from the bottom: follow again only if that is at
   * the bottom (a message too near it to scroll to). Never found: back to following.
   * Returns whether it is following.
   */
  endLanding(found: boolean, fromBottom?: number): boolean
  /**
   * A smooth scroll to the bottom has started (send, the jump arrow): follow, and
   * read its in-between scroll events as still following until it gets there.
   * Before this they read as "scrolled up", so a log that grew mid-glide stopped
   * short and stopped following.
   */
  glide(): void
  /** His own wheel, touch or key: a glide is no longer ours, so scroll events decide again. */
  interrupt(): void
}

export function createFollow(): Follow {
  let pinned = true
  let landing = false
  let held = false
  let gliding = false
  let lastTop = 0
  return {
    get following() { return pinned && !landing && !held },
    open() { pinned = true; landing = false; held = false; gliding = false; lastTop = 0 },
    scrolled(fromBottom, top) {
      const up = top === undefined || top < lastTop - 1
      if (top !== undefined) lastTop = top
      if (landing) return null
      if (gliding) {
        if (fromBottom < AT_BOTTOM_PX) gliding = false
        pinned = true
        return true
      }
      if (fromBottom < AT_BOTTOM_PX) pinned = true
      // Held, the end can move away with no scroll of his.
      else if (up || held) pinned = false
      return pinned
    },
    release() { pinned = false; gliding = false },
    hold(on) { if (held) pinned = false; held = on; gliding = false },
    glide() { if (!landing) { pinned = true; gliding = true; held = false } },
    interrupt() { gliding = false },
    startLanding() { landing = true; pinned = false; gliding = false },
    endLanding(found, fromBottom = Infinity) {
      landing = false
      pinned = !found || fromBottom < AT_BOTTOM_PX
      return pinned
    },
  }
}
