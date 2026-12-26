// The deck's pure logic on the phone: where it opens, how each card reads to VoiceOver,
// and what a scroll means to the pager. No React, no React Native, no fetch, so node
// tests all of it (deckPlay.test.ts).
import { answered, gapParts, isGame, lookOf, startAt, truthLabel } from '../../lib/feed/deck.ts'
import type { DeckState, FeedCard, GameData } from '../../lib/feed/types.ts'
import { TAB_ROUTES, isProductivityApp, type NavTarget } from '../../shell/routes.ts'

/* The words and marks below are the desktop stage's own (web/src/feed/stageInput.ts,
   which reads the DOM, so node cannot load it): deckPlay.test.ts holds them to it. */

/** The end card's place in the deck, after the last card. */
export const END = 'end'

/**
 * Where the deck opens: the card he stopped at, or the end card once he has been
 * through to it. `finished` is the last card of the deck he finished, so another
 * round (a new last card) opens at his place again.
 */
export function opensAt(cards: Pick<FeedCard, 'id'>[], place: string | null | undefined, finished: string | null): string | null {
  if (!cards.length) return null
  if (finished && finished === cards[cards.length - 1].id) return END
  return cards[startAt(cards, place)].id
}

/** How big a card's words are set: by how many there are, so a short fact is loud and a long one fits. */
export function typeSize(text: string): 'xl' | 'l' | 'm' | 's' {
  const n = text.length
  return n <= 70 ? 'xl' : n <= 125 ? 'l' : n <= 190 ? 'm' : 's'
}

/** How a card stands in the strip. Never what a question's answer is. */
export type StripMark = 'right' | 'close' | 'wrong' | 'kept' | null
export const markOf = (card: Pick<FeedCard, 'type' | 'data' | 'liked'>): StripMark =>
  answered(card) ? (card.data.result.right ? 'right' : card.data.result.points ? 'close' : 'wrong') : card.liked ? 'kept' : null

/** "Card 3 of 12, Quiz, not played": a card's name for a screen reader. */
export function cardName(card: Pick<FeedCard, 'type' | 'data' | 'liked'>, i: number, n: number): string {
  const mark = markOf(card)
  const said = mark === 'right' ? ', answered right' : mark === 'close' ? ', answered close' : mark === 'wrong' ? ', answered wrong' : isGame(card.type) ? ', not played' : mark === 'kept' ? (/^(fact|onthisday)$/.test(card.type) ? ', kept' : ', liked') : ''
  return `Card ${i + 1} of ${n}, ${lookOf(card.type).label}${said}`
}

/** The score line over the deck: "4 of 5 right", with the run once there is one. Nothing before the first game. */
export function scoreLine(deck: Pick<DeckState, 'games' | 'run'> | null | undefined): string | null {
  if (!deck?.games.played) return null
  const run = deck.run.now >= 2 ? ` · ${deck.run.now} in a row` : ''
  return `${deck.games.right} of ${deck.games.played} right${run}`
}

/** A played game as one line, its answer in place: what he missed, on the end card. */
export function answeredLine(card: FeedCard): string {
  const d = card.data as GameData
  const truth = truthLabel(card)
  if (!truth) return ''
  const parts = gapParts(d.prompt)
  return parts.length > 1 ? parts.join(truth) : d.prompt ? `${truth}: ${d.prompt}` : `${d.question || card.title || ''} ${truth}`.trim()
}

/* ------------------------------------------------------ the phone's own */

/** A question as VoiceOver reads it: its gap said as "blank" until he has answered. */
export function askedAloud(card: Pick<FeedCard, 'type' | 'title' | 'data'>): string {
  const d = card.data as GameData
  const parts = gapParts(d.prompt)
  return parts.length > 1 ? parts.join(truthLabel(card) ?? 'blank') : d.prompt || d.question || card.title || ''
}

/** Only the card on screen and the ones either side of it are drawn; every other holds its place, empty. */
export const isNear = (i: number, index: number) => Math.abs(i - index) <= 1

/** The card a scroll position shows: the one past half way. */
export const pageAt = (y: number, height: number, count: number) =>
  height > 0 ? Math.min(count - 1, Math.max(0, Math.round(y / height))) : 0

/**
 * What a scroll means. His own swipe moves the deck as a card passes half way; the
 * page's own scroll to a card he asked for (Next, the end card's lists) must not
 * read the cards it passes as cards he chose.
 */
export function createPager(start: number) {
  let index = start
  let heading: number | null = null
  return {
    get index() { return index },
    /** The card he has just swiped to, or null when nothing changed. */
    scrolled(y: number, height: number, count: number): number | null {
      if (height <= 0) return null
      const at = pageAt(y, height, count)
      if (heading != null) {
        if (at === heading) heading = null
        return null
      }
      if (at === index) return null
      index = at
      return at
    },
    /** The page is to scroll there: true to glide, false to jump. A longer way would pass cards that are not drawn. Null when it stands there already. */
    go(to: number, calm: boolean): boolean | null {
      if (to === index) return null
      const near = Math.abs(to - index) === 1
      index = to
      heading = to
      return near && !calm
    },
    /** His finger is on it: whatever scroll of the page's was running is his now. */
    held() { heading = null },
  }
}

/**
 * What is over the deck. Under `aside` no card counts as seen or timed (a digest archives
 * real mail once it is): the drawer slides the page away and leaves it focused. The
 * reader is the card's own page, so its time still counts. `covered` stops a video.
 */
export function overDeck(o: { focused: boolean; drawer: boolean; sheet: boolean; slides: boolean; reader: boolean }): { aside: boolean; covered: boolean } {
  const aside = o.drawer || o.sheet || o.slides
  return { aside, covered: aside || o.reader || !o.focused }
}

/** The top of a played game's result at the phone's own text size: how he did, and the first line of why. */
const RESULT_TOP = 62
/**
 * Where a card scrolls to as its result comes in, or null when the result's first lines
 * are on screen already. Only as far as they need, so what he answered stays above them,
 * and never past `most`: a card about its picture keeps the picture in view.
 */
export function revealTo({ at, box, y, text = 1, most = Infinity }: { at: number; box: number; y: number; text?: number; most?: number }): number | null {
  if (!(box > 0)) return null
  const to = Math.max(0, Math.min(y + RESULT_TOP * text - box, most))
  return to > at ? to : null
}

/** How far the guess's track stands in from the screen's left edge, so a drag along it is never the drawer's (DRAWER_EDGE). */
export const TRACK_LEFT = 44
/** A drag this far sideways is the slider's; this far up or down first, it is the deck's. */
export const TRACK_SLOP = { x: 6, y: 12 }

/** The value under a finger on the track, on the slider's own grid. */
export function valueAt(x: number, width: number, min: number, max: number, step: number): number {
  const s = step > 0 ? step : 1
  const share = width > 0 ? Math.min(1, Math.max(0, x / width)) : 0
  const v = min + Math.round((share * (max - min)) / s) * s
  return Number(Math.min(max, Math.max(min, v)).toFixed(6))
}

/** The slider ticks in the hand this many times from end to end, however fine its grid. */
export const NOTCHES = 24
export const notchOf = (value: number, min: number, max: number) => (max > min ? Math.round(((value - min) / (max - min)) * NOTCHES) : 0)
/** One VoiceOver swipe up or down: a twentieth of the way, and never less than a step. */
export const swipeSteps = (min: number, max: number, step: number) => Math.max(1, Math.round((max - min) / (step > 0 ? step : 1) / 20))

/** The app's own page for a dashboard path a card names ("/productivity/habits"), or null when the app has none (Dev). */
export function pageOf(path: string | null | undefined): NavTarget | null {
  const [tab, app] = String(path || '').split(/[?#]/)[0].split('/').slice(1)
  if (!path?.startsWith('/') || !Object.prototype.hasOwnProperty.call(TAB_ROUTES, tab)) return null
  return tab === 'productivity' && app ? (isProductivityApp(app) ? { tab, app } : null) : { tab }
}
